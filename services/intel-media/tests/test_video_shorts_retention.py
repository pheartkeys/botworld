import shutil
import subprocess
import cv2
import pytest
from fastapi.testclient import TestClient

from intel_media.app import create_app
from intel_media.config import IntelMediaSettings
from intel_media.creative_video.retention import compute_retention_curve
from intel_media.storage import ArtifactStore


def _make_test_mp4(path, width: int, height: int, silent: bool = False):
    cmd = [
        "ffmpeg",
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        f"testsrc=duration=3:size={width}x{height}:rate=24",
    ]
    if not silent:
        cmd += ["-f", "lavfi", "-i", "sine=frequency=440:duration=3"]
    cmd += ["-c:v", "libx264", "-pix_fmt", "yuv420p", str(path)]
    subprocess.run(cmd, check=True, shell=False)


def test_retention_curve_clamps_0_to_100_and_rewards_strong_hook():
    curve_hi, score_hi = compute_retention_curve(
        duration_sec=5.0,
        audio_rms=[0.95, 0.85, 0.80, 0.70, 0.65],
        visual_motion=[0.9, 0.6, 0.5, 0.5, 0.4],
        face_hook_ratio=1.0,
        words_per_sec=2.8,
    )
    curve_lo, score_lo = compute_retention_curve(
        duration_sec=5.0,
        audio_rms=[0.0, 0.0, 0.0, 0.0, 0.0],
        visual_motion=[0.0, 0.0, 0.0, 0.0, 0.0],
        face_hook_ratio=0.0,
        words_per_sec=0.0,
    )
    assert 0.0 <= score_lo < score_hi <= 100.0
    assert all(0.0 <= p.retention_pct <= 100.0 for p in curve_hi + curve_lo)
    assert len(curve_hi) == 5


@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg binary required for media encode test")
def test_clips_16_by_9_and_silent_vertical_videos_to_1080x1920_without_yunet_file(tmp_path):
    src = tmp_path / "landscape.mp4"
    _make_test_mp4(src, 1280, 720, silent=True)

    store_dir = tmp_path / "store"
    settings = IntelMediaSettings(
        internal_token="tok",
        sandbox_mode=True,
        artifact_dir=str(store_dir),
        yunet_model_path=str(tmp_path / "missing_yunet.onnx"),  # triggers graceful fallback
    )
    client = TestClient(create_app(settings))
    store = ArtifactStore(store_dir)

    src_uri = store.put_bytes("ws-1", "raw/landscape.mp4", src.read_bytes(), "video/mp4")

    res = client.post(
        "/internal/video/clip-and-score",
        headers={"x-internal-token": "tok"},
        json={
            "workspace_id": "ws-1",
            "source_video_url": src_uri,
            "start_sec": 0.0,
            "end_sec": 2.5,
            "caption_style": "bold_amber;rm -rf /",
            "transcript_words": [
                {"word": "Ship", "start": 0.1, "end": 0.5},
                {"word": "faster", "start": 0.6, "end": 1.1},
            ],
        },
    )
    assert res.status_code == 200
    body = res.json()
    assert 0.0 <= body["overall_score"] <= 100.0
    assert all(0.0 <= p["retention_pct"] <= 100.0 for p in body["predicted_retention_curve"])
    assert body["width"] == 1080 and body["height"] == 1920
    assert len(body["captions"]) >= 1
    assert "start" in body["captions"][0] and "end" in body["captions"][0]
    assert "start_sec" not in body["captions"][0] and "end_sec" not in body["captions"][0]
    assert body["caption_style_applied"] == "bold_amber"

    out_file = store_dir / "ws-1" / body["clip_video_url"].split("ws-1/", 1)[1]
    cap = cv2.VideoCapture(str(out_file))
    assert int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)) == 1080
    assert int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT)) == 1920
    cap.release()

    # Also verify pre-vertical (1080x1920) zero-word silent video degrades cleanly
    vert_src = tmp_path / "vertical.mp4"
    _make_test_mp4(vert_src, 1080, 1920, silent=True)
    vert_uri = store.put_bytes("ws-1", "raw/vertical.mp4", vert_src.read_bytes(), "video/mp4")
    res_vert = client.post(
        "/internal/video/clip-and-score",
        headers={"x-internal-token": "tok"},
        json={
            "workspace_id": "ws-1",
            "source_video_url": vert_uri,
            "start_sec": 0.0,
            "end_sec": 2.0,
            "caption_style": "clean_white",
            "transcript_words": [],
        },
    )
    assert res_vert.status_code == 200
    assert res_vert.json()["width"] == 1080 and res_vert.json()["height"] == 1920

    # Invalid workspace_id rejected with 422
    res_bad_ws = client.post(
        "/internal/video/clip-and-score",
        headers={"x-internal-token": "tok"},
        json={"workspace_id": "../escape", "source_video_url": src_uri},
    )
    assert res_bad_ws.status_code == 422

    # Cross-workspace URI rejected with 403
    other_uri = store.put_bytes("ws-2", "raw/other.mp4", src.read_bytes(), "video/mp4")
    res_cross = client.post(
        "/internal/video/clip-and-score",
        headers={"x-internal-token": "tok"},
        json={"workspace_id": "ws-1", "source_video_url": other_uri},
    )
    assert res_cross.status_code == 403

    # Missing artifact rejected with 404
    res_missing = client.post(
        "/internal/video/clip-and-score",
        headers={"x-internal-token": "tok"},
        json={"workspace_id": "ws-1", "source_video_url": "s3://botworld-artifacts/ws-1/raw/missing.mp4"},
    )
    assert res_missing.status_code == 404

    # Corrupt video bytes rejected with 422 instead of 500
    corrupt_uri = store.put_bytes("ws-1", "raw/corrupt.mp4", b"NOT_A_VALID_MP4_STREAM", "video/mp4")
    res_corrupt = client.post(
        "/internal/video/clip-and-score",
        headers={"x-internal-token": "tok"},
        json={"workspace_id": "ws-1", "source_video_url": corrupt_uri},
    )
    assert res_corrupt.status_code == 422

