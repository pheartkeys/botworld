"""
OpenCV YuNet ONNX 9:16 Shorts Clipper, FFmpeg/`faster-whisper`/`.ass` Captions & Retention Scorer.

Permissive Reference Attribution:
OpenCV YuNet ONNX (`cv2.FaceDetectorYN`) 9:16 active-speaker reframing with center-crop
degradation and `.ass` caption styling adapted with reference to AI-Content-Studio (MIT License).
All FFmpeg subprocess calls strictly enforce `shell=False` argument lists.
"""

from __future__ import annotations

from dataclasses import dataclass
import hashlib
import math
from pathlib import Path
import shutil
import subprocess
import tempfile
import uuid
import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont
import pysubs2

from intel_media.config import IntelMediaSettings
from intel_media.creative_video.retention import compute_retention_curve
from intel_media.models import (
    CaptionCue,
    TranscriptWord,
    VideoClipAndScoreRequest,
    VideoClipAndScoreResponse,
)
from intel_media.security import (
    ArtifactNotFoundError,
    CrossWorkspaceArtifactError,
    InvalidMediaSourceError,
)
from intel_media.storage import ArtifactStore

OUT_WIDTH = 1080
OUT_HEIGHT = 1920


@dataclass(frozen=True, slots=True)
class CaptionTheme:
    style_id: str
    text_rgb: tuple[int, int, int]
    bg_rgba: tuple[int, int, int, int]
    ass_primary: pysubs2.Color
    ass_outline: pysubs2.Color


ALLOWED_CAPTION_STYLES: dict[str, CaptionTheme] = {
    "bold_amber": CaptionTheme(
        style_id="bold_amber",
        text_rgb=(251, 191, 36),
        bg_rgba=(15, 23, 42, 224),
        ass_primary=pysubs2.Color(251, 191, 36, 0),
        ass_outline=pysubs2.Color(15, 23, 42, 0),
    ),
    "clean_white": CaptionTheme(
        style_id="clean_white",
        text_rgb=(255, 255, 255),
        bg_rgba=(15, 23, 42, 212),
        ass_primary=pysubs2.Color(255, 255, 255, 0),
        ass_outline=pysubs2.Color(15, 23, 42, 0),
    ),
    "neon_cyan": CaptionTheme(
        style_id="neon_cyan",
        text_rgb=(56, 189, 248),
        bg_rgba=(9, 13, 24, 228),
        ass_primary=pysubs2.Color(56, 189, 248, 0),
        ass_outline=pysubs2.Color(9, 13, 24, 0),
    ),
    "minimal_slate": CaptionTheme(
        style_id="minimal_slate",
        text_rgb=(241, 245, 249),
        bg_rgba=(30, 41, 59, 200),
        ass_primary=pysubs2.Color(241, 245, 249, 0),
        ass_outline=pysubs2.Color(30, 41, 59, 0),
    ),
}


def resolve_whitelisted_caption_theme(raw_style: str | None) -> CaptionTheme:
    """Strictly whitelist caption style tokens so arbitrary user strings never enter subprocess args."""
    candidate = (raw_style or "bold_amber").strip().lower()
    if candidate in ALLOWED_CAPTION_STYLES:
        return ALLOWED_CAPTION_STYLES[candidate]
    prefix = candidate.split(";", 1)[0].split(" ", 1)[0].strip()
    if prefix in ALLOWED_CAPTION_STYLES:
        return ALLOWED_CAPTION_STYLES[prefix]
    return ALLOWED_CAPTION_STYLES["bold_amber"]


def _resolve_ffmpeg_binary() -> str:
    found = shutil.which("ffmpeg")
    if found:
        return found
    for fallback in ("/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/usr/bin/ffmpeg"):
        if Path(fallback).is_file():
            return fallback
    raise RuntimeError("ffmpeg binary is not installed or not on PATH")


def _even(val: int, minimum: int = 2) -> int:
    v = max(minimum, int(val))
    return v if v % 2 == 0 else v - 1


def _compute_9_by_16_crop_box(
    src_w: int,
    src_h: int,
    focus_cx: float | None,
    focus_cy: float | None,
) -> tuple[int, int, int, int]:
    target_aspect = 9.0 / 16.0
    src_aspect = src_w / max(1.0, float(src_h))

    cx = focus_cx if focus_cx is not None else (src_w / 2.0)
    cy = focus_cy if focus_cy is not None else (src_h / 2.0)

    if src_aspect >= target_aspect:
        crop_h = _even(src_h)
        crop_w = min(_even(src_w), _even(int(round(crop_h * target_aspect))))
        crop_y = 0
        raw_x = int(round(cx - crop_w / 2.0))
        crop_x = max(0, min(src_w - crop_w, raw_x))
        crop_x = crop_x - (crop_x % 2)
    else:
        crop_w = _even(src_w)
        crop_h = min(_even(src_h), _even(int(round(crop_w / target_aspect))))
        crop_x = 0
        raw_y = int(round(cy - crop_h / 2.0))
        crop_y = max(0, min(src_h - crop_h, raw_y))
        crop_y = crop_y - (crop_y % 2)

    return crop_x, crop_y, crop_w, crop_h


def _group_words_into_cues(
    words: list[TranscriptWord],
    start_offset_sec: float,
    clip_duration_sec: float,
    max_words_per_cue: int = 4,
) -> list[CaptionCue]:
    valid: list[TranscriptWord] = []
    for w in words:
        text = w.word.strip()
        if not text:
            continue
        rel_start = max(0.0, w.start - start_offset_sec)
        rel_end = min(clip_duration_sec, max(rel_start + 0.12, w.end - start_offset_sec))
        if rel_start >= clip_duration_sec:
            continue
        valid.append(TranscriptWord(word=text, start=rel_start, end=rel_end))

    cues: list[CaptionCue] = []
    for idx in range(0, len(valid), max_words_per_cue):
        chunk = valid[idx : idx + max_words_per_cue]
        cues.append(
            CaptionCue(
                text=" ".join(item.word for item in chunk),
                start=round(chunk[0].start, 3),
                end=round(chunk[-1].end, 3),
            )
        )
    return cues


def _build_ass_bytes(cues: list[CaptionCue], theme: CaptionTheme) -> bytes:
    subs = pysubs2.SSAFile()
    subs.info["PlayResX"] = str(OUT_WIDTH)
    subs.info["PlayResY"] = str(OUT_HEIGHT)

    style = pysubs2.SSAStyle(
        fontname="Inter",
        fontsize=64.0,
        primarycolor=theme.ass_primary,
        outlinecolor=theme.ass_outline,
        bold=True,
        outline=4.0,
        shadow=1.0,
        alignment=pysubs2.Alignment.BOTTOM_CENTER,
        marginv=260,
    )
    subs.styles["Default"] = style

    for cue in cues:
        subs.append(
            pysubs2.SSAEvent(
                start=int(round(cue.start * 1000)),
                end=int(round(cue.end * 1000)),
                text=cue.text.replace("\n", " "),
            )
        )
    return subs.to_string("ass").encode("utf-8")


def _render_caption_overlay_png(path: Path, text: str, theme: CaptionTheme) -> None:
    canvas = Image.new("RGBA", (OUT_WIDTH, OUT_HEIGHT), (0, 0, 0, 0))
    draw = ImageDraw.Draw(canvas, "RGBA")
    try:
        font = ImageFont.load_default(size=54)
    except TypeError:
        font = ImageFont.load_default()

    clean_text = text.strip()[:64]
    bbox = draw.textbbox((0, 0), clean_text, font=font)
    text_w = max(80, bbox[2] - bbox[0])
    text_h = max(36, bbox[3] - bbox[1])

    pad_x, pad_y = 38, 22
    box_w = min(OUT_WIDTH - 96, text_w + 2 * pad_x)
    box_h = text_h + 2 * pad_y
    box_x = (OUT_WIDTH - box_w) // 2
    box_y = OUT_HEIGHT - 380

    draw.rounded_rectangle(
        (box_x, box_y, box_x + box_w, box_y + box_h),
        radius=24,
        fill=theme.bg_rgba,
    )
    text_x = box_x + max(16, (box_w - text_w) // 2)
    text_y = box_y + pad_y - bbox[1]
    draw.text((text_x, text_y), clean_text, font=font, fill=(*theme.text_rgb, 255))
    canvas.save(path, format="PNG")


class ShortsClipperService:
    """Reframes source videos to 9:16 (1080x1920), burns styled captions, and scores retention."""

    def __init__(self, settings: IntelMediaSettings, store: ArtifactStore) -> None:
        self._settings = settings
        self._store = store

    def _create_yunet_detector(self) -> cv2.FaceDetectorYN | None:
        model_path = (self._settings.yunet_model_path or "").strip()
        if not model_path or not Path(model_path).is_file():
            return None
        try:
            return cv2.FaceDetectorYN.create(model_path, "", (320, 320), 0.7)
        except cv2.error:
            return None

    def _analyze_video_window(
        self,
        video_path: Path,
        start_sec: float,
        end_sec: float | None,
    ) -> tuple[int, int, float, float, float | None, float | None, list[float], float, str]:
        cap = cv2.VideoCapture(str(video_path))
        if not cap.isOpened():
            raise InvalidMediaSourceError("Unable to decode source video file")

        try:
            src_w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
            src_h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
            total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
            if src_w <= 0 or src_h <= 0 or total_frames <= 0:
                raise InvalidMediaSourceError("Source video contains zero decodable frames")
            fps = float(cap.get(cv2.CAP_PROP_FPS))
            if fps <= 0.0 or math.isnan(fps):
                fps = 24.0
            total_dur = total_frames / fps

            clip_start = max(0.0, min(start_sec, max(0.0, total_dur - 0.25)))
            target_end = end_sec if end_sec is not None else min(total_dur, clip_start + 30.0)
            clip_end = max(clip_start + 0.25, min(target_end, total_dur))
            clip_dur = clip_end - clip_start

            detector = self._create_yunet_detector()
            if detector is not None:
                detector.setInputSize((src_w, src_h))

            num_secs = max(1, int(math.ceil(clip_dur)))
            motion_per_sec: list[float] = []
            face_centers_x: list[float] = []
            face_centers_y: list[float] = []
            hook_samples = 0
            hook_face_hits = 0
            prev_gray: np.ndarray | None = None

            for sec_idx in range(num_secs):
                sample_time = min(clip_end - 0.02, clip_start + sec_idx + 0.2)
                cap.set(cv2.CAP_PROP_POS_MSEC, max(0.0, sample_time * 1000.0))
                ok, frame = cap.read()
                if not ok or frame is None:
                    motion_per_sec.append(0.0)
                    continue

                gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
                small_gray = cv2.resize(gray, (160, 90))
                if prev_gray is not None:
                    diff = float(np.mean(cv2.absdiff(small_gray, prev_gray))) / 64.0
                    motion_per_sec.append(max(0.0, min(1.0, diff)))
                else:
                    motion_per_sec.append(0.25)
                prev_gray = small_gray

                if sec_idx < 3:
                    hook_samples += 1

                if detector is not None:
                    try:
                        _, faces = detector.detect(frame)
                    except cv2.error:
                        faces = None
                    if faces is not None and len(faces) > 0:
                        best = max(faces, key=lambda f: float(f[2] * f[3]))
                        fx, fy, fw, fh = float(best[0]), float(best[1]), float(best[2]), float(best[3])
                        face_centers_x.append(fx + fw / 2.0)
                        face_centers_y.append(fy + fh / 2.0)
                        if sec_idx < 3:
                            hook_face_hits += 1

            focus_cx = float(np.median(face_centers_x)) if face_centers_x else None
            focus_cy = float(np.median(face_centers_y)) if face_centers_y else None
            tracking_mode = "yunet_onnx" if face_centers_x else "center_fallback"
            face_hook_ratio = (hook_face_hits / hook_samples) if (detector is not None and hook_samples > 0) else 0.35

            return (
                src_w,
                src_h,
                clip_start,
                clip_dur,
                focus_cx,
                focus_cy,
                motion_per_sec,
                face_hook_ratio,
                tracking_mode,
            )
        finally:
            cap.release()

    def _extract_audio_rms_per_sec(
        self,
        ffmpeg_bin: str,
        video_path: Path,
        clip_start: float,
        clip_dur: float,
    ) -> list[float]:
        num_secs = max(1, int(math.ceil(clip_dur)))
        cmd = [
            ffmpeg_bin,
            "-hide_banner",
            "-loglevel",
            "error",
            "-ss",
            f"{clip_start:.3f}",
            "-t",
            f"{clip_dur:.3f}",
            "-i",
            str(video_path),
            "-vn",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-f",
            "s16le",
            "pipe:1",
        ]
        try:
            proc = subprocess.run(cmd, capture_output=True, check=False, shell=False, timeout=60)
        except subprocess.TimeoutExpired as exc:
            raise InvalidMediaSourceError("Timed out decoding source audio track") from exc
        if proc.returncode != 0 or not proc.stdout:
            return [0.0] * num_secs

        samples = np.frombuffer(proc.stdout, dtype=np.int16).astype(np.float32) / 32768.0
        if samples.size == 0:
            return [0.0] * num_secs

        sr = 16000
        rms_list: list[float] = []
        for sec_idx in range(num_secs):
            chunk = samples[sec_idx * sr : (sec_idx + 1) * sr]
            if chunk.size == 0:
                rms_list.append(0.0)
            else:
                rms = float(np.sqrt(np.mean(chunk * chunk)))
                rms_list.append(max(0.0, min(1.0, rms * 3.2)))
        return rms_list

    def _maybe_transcribe_with_whisper(
        self,
        video_path: Path,
        clip_start: float,
        clip_dur: float,
    ) -> list[TranscriptWord]:
        if not self._settings.enable_whisper:
            return []
        try:
            from faster_whisper import WhisperModel
        except ImportError:
            return []

        try:
            model = WhisperModel(self._settings.whisper_model_size, device="cpu", compute_type="int8")
            segments, _info = model.transcribe(str(video_path), word_timestamps=True)
            words: list[TranscriptWord] = []
            clip_end = clip_start + clip_dur
            for seg in segments:
                for w in getattr(seg, "words", None) or []:
                    if w.end < clip_start or w.start > clip_end:
                        continue
                    words.append(TranscriptWord(word=str(w.word).strip(), start=float(w.start), end=float(w.end)))
            return words
        except Exception:
            return []

    def clip_and_score(
        self,
        req: VideoClipAndScoreRequest,
        source_bytes: bytes | None = None,
    ) -> VideoClipAndScoreResponse:
        ffmpeg_bin = _resolve_ffmpeg_binary()
        if source_bytes is not None:
            raw_video = source_bytes
        else:
            try:
                raw_video = self._store.get_bytes(req.source_video_url, expected_workspace_id=req.workspace_id)
            except (CrossWorkspaceArtifactError, ArtifactNotFoundError):
                raise
            except FileNotFoundError as exc:
                raise ArtifactNotFoundError(str(exc)) from exc
            except ValueError as exc:
                raise InvalidMediaSourceError(f"Invalid source_video_url: {exc}") from exc
        if not raw_video:
            raise InvalidMediaSourceError("Source video byte stream is empty")
        theme = resolve_whitelisted_caption_theme(req.caption_style)

        with tempfile.TemporaryDirectory(prefix="botworld_shorts_") as tmp_dir_str:
            tmp_dir = Path(tmp_dir_str)
            in_mp4 = tmp_dir / "source.mp4"
            out_mp4 = tmp_dir / "short_1080x1920.mp4"
            in_mp4.write_bytes(raw_video)

            try:
                (
                    src_w,
                    src_h,
                    clip_start,
                    clip_dur,
                    focus_cx,
                    focus_cy,
                    visual_motion,
                    face_hook_ratio,
                    tracking_mode,
                ) = self._analyze_video_window(in_mp4, req.start_sec, req.end_sec)
            except InvalidMediaSourceError:
                raise
            except (ValueError, cv2.error) as exc:
                raise InvalidMediaSourceError(f"Corrupt or unreadable video source: {exc}") from exc

            crop_x, crop_y, crop_w, crop_h = _compute_9_by_16_crop_box(src_w, src_h, focus_cx, focus_cy)
            audio_rms = self._extract_audio_rms_per_sec(ffmpeg_bin, in_mp4, clip_start, clip_dur)

            transcript_words = (
                req.transcript_words
                if req.transcript_words is not None
                else self._maybe_transcribe_with_whisper(in_mp4, clip_start, clip_dur)
            )
            cues = _group_words_into_cues(transcript_words, start_offset_sec=clip_start, clip_duration_sec=clip_dur)
            capped_cues = cues[:24]

            ass_bytes = _build_ass_bytes(capped_cues, theme)
            digest = hashlib.sha256(f"{req.source_video_url}:{uuid.uuid4().hex}".encode("utf-8")).hexdigest()[:12]
            subtitle_ass_url = self._store.put_bytes(
                req.workspace_id,
                f"shorts/short-{digest}.ass",
                ass_bytes,
                "text/x-ssa",
            )

            base_filter = f"crop={crop_w}:{crop_h}:{crop_x}:{crop_y},scale={OUT_WIDTH}:{OUT_HEIGHT},setsar=1"
            cmd: list[str] = [
                ffmpeg_bin,
                "-y",
                "-hide_banner",
                "-loglevel",
                "error",
                "-ss",
                f"{clip_start:.3f}",
                "-t",
                f"{clip_dur:.3f}",
                "-i",
                str(in_mp4),
            ]

            if not capped_cues:
                cmd += [
                    "-vf",
                    base_filter,
                    "-map",
                    "0:v:0",
                    "-map",
                    "0:a?",
                ]
            else:
                filter_steps = [f"[0:v]{base_filter}[v0]"]
                for idx, cue in enumerate(capped_cues):
                    cue_png = tmp_dir / f"cue_{idx}.png"
                    _render_caption_overlay_png(cue_png, cue.text, theme)
                    cmd += ["-i", str(cue_png)]
                    in_idx = idx + 1
                    s_t = max(0.0, cue.start)
                    e_t = max(s_t + 0.08, cue.end)
                    filter_steps.append(
                        f"[v{idx}][{in_idx}:v]overlay=0:0:eof_action=repeat:enable='between(t,{s_t:.3f},{e_t:.3f})'[v{in_idx}]"
                    )
                final_label = f"[v{len(capped_cues)}]"
                cmd += [
                    "-filter_complex",
                    ";".join(filter_steps),
                    "-map",
                    final_label,
                    "-map",
                    "0:a?",
                ]

            cmd += [
                "-c:v",
                "libx264",
                "-preset",
                "ultrafast",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                str(out_mp4),
            ]
            try:
                subprocess.run(cmd, check=True, shell=False, timeout=60)
            except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as exc:
                raise InvalidMediaSourceError("FFmpeg failed or timed out encoding 9:16 video clip") from exc
            clip_bytes = out_mp4.read_bytes()

        clip_video_url = self._store.put_bytes(
            req.workspace_id,
            f"shorts/short-{digest}.mp4",
            clip_bytes,
            "video/mp4",
        )

        total_words = sum(len(c.text.split()) for c in cues)
        words_per_sec = total_words / max(0.5, clip_dur)
        curve, overall_score = compute_retention_curve(
            duration_sec=clip_dur,
            audio_rms=audio_rms,
            visual_motion=visual_motion,
            face_hook_ratio=face_hook_ratio,
            words_per_sec=words_per_sec,
        )

        return VideoClipAndScoreResponse(
            clip_video_url=clip_video_url,
            subtitle_ass_url=subtitle_ass_url,
            width=OUT_WIDTH,
            height=OUT_HEIGHT,
            duration_sec=round(clip_dur, 3),
            overall_score=overall_score,
            predicted_retention_curve=curve,
            captions=cues,
            caption_style_applied=theme.style_id,
            face_tracking_mode="yunet_onnx" if tracking_mode == "yunet_onnx" else "center_fallback",
        )
