from __future__ import annotations

import base64
import hashlib
import io
import json
import math
from pathlib import Path
import tempfile
import uuid
import cv2
import numpy as np
from PIL import Image
import trimesh

from intel_media.config import IntelMediaSettings
from intel_media.models import AvatarDepthMeshRequest, AvatarDepthMeshResponse
from intel_media.security import CrossWorkspaceArtifactError, InvalidAvatarSourceError
from intel_media.storage import ArtifactStore

MAX_SCAN_VIDEO_DURATION_SEC = 5.5


def _crop_head_only_with_margin(
    bgr: np.ndarray,
    box: tuple[int, int, int, int],
    margin_ratio: float = 0.15,
) -> np.ndarray:
    """Crop strictly to head bounds (+15% margin), excluding shoulders, torso, and limbs."""
    img_h, img_w = bgr.shape[:2]
    x, y, w, h = box
    if w <= 4 or h <= 4:
        raise InvalidAvatarSourceError("Detected face region is too small for volumetric mesh reconstruction")

    pad_x = int(round(w * margin_ratio))
    pad_y_top = int(round(h * margin_ratio))
    # Tighter bottom margin prevents torso/shoulder bleed into the floating-head silhouette
    pad_y_bottom = int(round(h * (margin_ratio * 0.65)))

    x0 = max(0, x - pad_x)
    y0 = max(0, y - pad_y_top)
    x1 = min(img_w, x + w + pad_x)
    y1 = min(img_h, y + h + pad_y_bottom)

    if x1 - x0 < 8 or y1 - y0 < 8:
        raise InvalidAvatarSourceError("Cropped head region is empty")
    return bgr[y0:y1, x0:x1].copy()


def _compute_normalized_depth_grid(head_bgr: np.ndarray, grid_size: int) -> tuple[np.ndarray, np.ndarray]:
    """Build smooth limb-free [0.0, 1.0] depth grid + matching RGB albedo grid."""
    resized_bgr = cv2.resize(head_bgr, (grid_size, grid_size), interpolation=cv2.INTER_AREA)
    rgb = cv2.cvtColor(resized_bgr, cv2.COLOR_BGR2RGB)
    gray = cv2.cvtColor(resized_bgr, cv2.COLOR_BGR2GRAY).astype(np.float32) / 255.0
    smooth_luma = cv2.GaussianBlur(gray, (5, 5), 0.9)

    lin = np.linspace(-1.0, 1.0, grid_size, dtype=np.float32)
    yy, xx = np.meshgrid(lin, lin, indexing="ij")

    # Elliptical head mask (slightly taller cranial oval, zero neck/torso/limbs)
    rx = xx / 0.92
    ry = yy / 0.98
    r2 = rx * rx + ry * ry
    inside = r2 < 1.0

    dome = np.zeros((grid_size, grid_size), dtype=np.float32)
    dome[inside] = np.sqrt(np.clip(1.0 - r2[inside], 0.0, 1.0))

    # Subtle central nose/brow volumetric ridge + smoothed facial luminance relief
    nose_ridge = np.exp(-((xx / 0.24) ** 2 + ((yy - 0.04) / 0.34) ** 2)).astype(np.float32)
    edge_taper = np.clip((1.0 - r2) / 0.25, 0.0, 1.0)

    raw_depth = (0.70 * dome + 0.18 * smooth_luma * dome + 0.12 * nose_ridge * dome) * edge_taper
    raw_depth[~inside] = 0.0

    max_val = float(np.max(raw_depth))
    if max_val > 1e-6:
        raw_depth = raw_depth / max_val
    depth_clamped = np.clip(raw_depth, 0.0, 1.0)
    return depth_clamped, rgb


def _build_zero_bone_floating_head_glb(depth_map: np.ndarray, rgb_grid: np.ndarray) -> bytes:
    """Construct a closed, zero-bone glTF 2.0 (.glb) floating-head mesh with vertex albedo colors."""
    h, w = depth_map.shape
    xs = np.linspace(-0.45, 0.45, w, dtype=np.float32)
    ys = np.linspace(0.50, -0.50, h, dtype=np.float32)
    yy, xx = np.meshgrid(ys, xs, indexing="ij")

    front_z = (depth_map * 0.38).astype(np.float32)
    back_z = (-0.28 * depth_map).astype(np.float32)

    front_verts = np.stack([xx, yy, front_z], axis=-1).reshape(-1, 3)
    back_verts = np.stack([xx, yy, back_z], axis=-1).reshape(-1, 3)
    vertices = np.concatenate([front_verts, back_verts], axis=0)

    rgba_front = np.concatenate(
        [rgb_grid.reshape(-1, 3), np.full((h * w, 1), 255, dtype=np.uint8)],
        axis=1,
    )
    # Slightly shaded cranial back-of-head albedo
    rgba_back = np.concatenate(
        [(rgb_grid.reshape(-1, 3).astype(np.float32) * 0.72).astype(np.uint8), np.full((h * w, 1), 255, dtype=np.uint8)],
        axis=1,
    )
    vertex_colors = np.concatenate([rgba_front, rgba_back], axis=0)

    faces: list[list[int]] = []
    offset = h * w
    for r in range(h - 1):
        for c in range(w - 1):
            i00 = r * w + c
            i10 = i00 + 1
            i01 = (r + 1) * w + c
            i11 = i01 + 1
            # Front surface CCW
            faces.append([i00, i01, i10])
            faces.append([i10, i01, i11])
            # Back dome reversed winding
            faces.append([offset + i00, offset + i10, offset + i01])
            faces.append([offset + i10, offset + i11, offset + i01])

    mesh = trimesh.Trimesh(
        vertices=vertices,
        faces=np.asarray(faces, dtype=np.int32),
        vertex_colors=vertex_colors,
        process=False,
    )
    exported = mesh.export(file_type="glb")
    return bytes(exported) if isinstance(exported, (bytes, bytearray)) else bytes(exported)


class VolumetricHeadBuilder:
    """Converts a <=5.5s face scan or selfie into a limb-free depth_grid + zero-bone .glb head."""

    def __init__(self, settings: IntelMediaSettings, store: ArtifactStore) -> None:
        self._settings = settings
        self._store = store

    def _probe_video_duration_sec(self, video_path: Path) -> float:
        cap = cv2.VideoCapture(str(video_path))
        if not cap.isOpened():
            return 0.0
        try:
            fps = float(cap.get(cv2.CAP_PROP_FPS))
            frames = float(cap.get(cv2.CAP_PROP_FRAME_COUNT))
            if fps <= 0.0 or math.isnan(fps) or frames <= 0.0 or math.isnan(frames):
                return 0.0
            return frames / fps
        finally:
            cap.release()

    def _detect_primary_head_box(self, bgr: np.ndarray) -> tuple[int, int, int, int] | None:
        h, w = bgr.shape[:2]
        if h < 16 or w < 16:
            return None

        # 1. YuNet ONNX detector when configured
        yunet_path = (self._settings.yunet_model_path or "").strip()
        if yunet_path and Path(yunet_path).is_file():
            try:
                detector = cv2.FaceDetectorYN.create(yunet_path, "", (w, h), 0.65)
                _, faces = detector.detect(bgr)
                if faces is not None and len(faces) > 0:
                    best = max(faces, key=lambda f: float(f[2] * f[3]))
                    return int(best[0]), int(best[1]), int(best[2]), int(best[3])
            except cv2.error:
                pass

        # 2. Built-in OpenCV Haar frontal face cascade
        cascade_file = Path(cv2.data.haarcascades) / "haarcascade_frontalface_default.xml"
        if cascade_file.is_file():
            gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
            cascade = cv2.CascadeClassifier(str(cascade_file))
            rects = cascade.detectMultiScale(gray, scaleFactor=1.1, minNeighbors=4, minSize=(24, 24))
            if rects is not None and len(rects) > 0:
                best_rect = max(rects, key=lambda r: int(r[2]) * int(r[3]))
                return int(best_rect[0]), int(best_rect[1]), int(best_rect[2]), int(best_rect[3])

        return None

    def _decode_selfie_frame(self, source_bytes: bytes) -> tuple[np.ndarray, tuple[int, int, int, int] | None]:
        if not source_bytes:
            raise InvalidAvatarSourceError("Empty selfie byte stream")
        buf = np.frombuffer(source_bytes, dtype=np.uint8)
        bgr = cv2.imdecode(buf, cv2.IMREAD_COLOR)
        if bgr is None or bgr.size == 0:
            raise InvalidAvatarSourceError("Corrupt or unsupported selfie image format")
        return bgr, self._detect_primary_head_box(bgr)

    def _decode_best_scan_video_frame(
        self,
        source_bytes: bytes,
        require_face_detection: bool,
    ) -> tuple[np.ndarray, tuple[int, int, int, int] | None]:
        if not source_bytes:
            raise InvalidAvatarSourceError("Empty scan video byte stream")

        with tempfile.TemporaryDirectory(prefix="botworld_avatar_scan_") as tmp_dir:
            vid_path = Path(tmp_dir) / "scan.mp4"
            vid_path.write_bytes(source_bytes)

            duration_sec = self._probe_video_duration_sec(vid_path)
            if duration_sec <= 0.0:
                raise InvalidAvatarSourceError("Corrupt or unreadable avatar scan video")
            if duration_sec > MAX_SCAN_VIDEO_DURATION_SEC:
                raise InvalidAvatarSourceError(
                    f"Avatar scan video duration {duration_sec:.2f}s exceeds {MAX_SCAN_VIDEO_DURATION_SEC}s limit"
                )

            cap = cv2.VideoCapture(str(vid_path))
            if not cap.isOpened():
                raise InvalidAvatarSourceError("Unable to open avatar scan video")

            best_frame: np.ndarray | None = None
            best_box: tuple[int, int, int, int] | None = None
            best_sharpness = -1.0
            try:
                frame_idx = 0
                while True:
                    ok, frame = cap.read()
                    if not ok or frame is None:
                        break
                    frame_idx += 1
                    if frame_idx % 2 == 0 and best_frame is not None:
                        continue
                    box = self._detect_primary_head_box(frame)
                    if require_face_detection and box is None:
                        continue
                    gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
                    sharpness = float(cv2.Laplacian(gray, cv2.CV_64F).var())
                    if sharpness > best_sharpness:
                        best_sharpness = sharpness
                        best_frame = frame.copy()
                        best_box = box
            finally:
                cap.release()

        if best_frame is None:
            raise InvalidAvatarSourceError("No valid face frame found in avatar scan video")
        return best_frame, best_box

    def build(
        self,
        req: AvatarDepthMeshRequest,
        source_bytes: bytes | None = None,
    ) -> AvatarDepthMeshResponse:
        if source_bytes is None:
            try:
                raw_bytes = self._store.get_bytes(req.source_url, expected_workspace_id=req.workspace_id)
            except CrossWorkspaceArtifactError:
                raise
            except (FileNotFoundError, ValueError) as exc:
                raise InvalidAvatarSourceError(f"Avatar source artifact unavailable: {exc}") from exc
        else:
            raw_bytes = source_bytes

        if req.source_kind == "SCAN_VIDEO":
            frame_bgr, head_box = self._decode_best_scan_video_frame(
                raw_bytes,
                require_face_detection=req.require_face_detection,
            )
        else:
            frame_bgr, head_box = self._decode_selfie_frame(raw_bytes)

        if head_box is None:
            if req.require_face_detection:
                raise InvalidAvatarSourceError("Zero human faces detected in avatar source")
            fh, fw = frame_bgr.shape[:2]
            side = int(min(fw, fh) * 0.62)
            head_box = ((fw - side) // 2, (fh - side) // 2, side, side)

        cropped_head_bgr = _crop_head_only_with_margin(frame_bgr, head_box, margin_ratio=0.15)
        grid_size = max(16, min(96, int(req.grid_size)))
        depth_map, rgb_grid = _compute_normalized_depth_grid(cropped_head_bgr, grid_size=grid_size)

        depth_grid = [round(float(v), 5) for v in depth_map.reshape(-1)]

        albedo_buf = io.BytesIO()
        Image.fromarray(cv2.cvtColor(cropped_head_bgr, cv2.COLOR_BGR2RGB), mode="RGB").save(
            albedo_buf,
            format="PNG",
        )
        albedo_png = albedo_buf.getvalue()

        mesh_payload = {
            "width": grid_size,
            "height": grid_size,
            "zeroBones": True,
            "depthGrid": depth_grid,
            "albedoBase64": base64.b64encode(albedo_png).decode("ascii"),
        }
        mesh_json_bytes = json.dumps(mesh_payload, separators=(",", ":")).encode("utf-8")
        glb_bytes = _build_zero_bone_floating_head_glb(depth_map, rgb_grid)

        digest = hashlib.sha256(f"{req.source_url}:{uuid.uuid4().hex}".encode("utf-8")).hexdigest()[:12]
        albedo_url = self._store.put_bytes(
            req.workspace_id,
            f"avatars/head-{digest}.albedo.png",
            albedo_png,
            "image/png",
        )
        mesh_json_url = self._store.put_bytes(
            req.workspace_id,
            f"avatars/head-{digest}.mesh.json",
            mesh_json_bytes,
            "application/json",
        )
        glb_url = self._store.put_bytes(
            req.workspace_id,
            f"avatars/head-{digest}.glb",
            glb_bytes,
            "model/gltf-binary",
        )

        return AvatarDepthMeshResponse(
            workspace_id=req.workspace_id,
            width=grid_size,
            height=grid_size,
            zero_bones=True,
            depth_grid=depth_grid,
            mesh_json_url=mesh_json_url,
            glb_url=glb_url,
            albedo_url=albedo_url,
        )
