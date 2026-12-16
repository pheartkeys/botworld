import io
import json
import struct
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw

from intel_media.app import create_app
from intel_media.avatar_depth.depth_builder import VolumetricHeadBuilder
from intel_media.config import IntelMediaSettings
from intel_media.storage import ArtifactStore


def _make_synthetic_portrait_png() -> bytes:
    img = Image.new("RGB", (256, 256), (20, 24, 34))
    d = ImageDraw.Draw(img)
    d.ellipse((68, 48, 188, 198), fill=(217, 155, 120))  # head oval
    d.ellipse((98, 102, 114, 116), fill=(25, 25, 30))  # left eye
    d.ellipse((142, 102, 158, 116), fill=(25, 25, 30))  # right eye
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def test_rejects_corrupt_no_face_and_over_5_second_video_sources(tmp_path, monkeypatch):
    store_dir = tmp_path / "store"
    store = ArtifactStore(store_dir)
    client = TestClient(
        create_app(IntelMediaSettings(internal_token="tok", sandbox_mode=True, artifact_dir=str(store_dir)))
    )

    corrupt_uri = store.put_bytes("ws-1", "avatars/bad.png", b"NOT_AN_IMAGE", "image/png")
    res_bad = client.post(
        "/internal/avatar/depth-mesh",
        headers={"x-internal-token": "tok"},
        json={"workspace_id": "ws-1", "source_url": corrupt_uri, "source_kind": "SELFIE_IMAGE"},
    )
    assert res_bad.status_code == 422
    assert res_bad.json()["detail"]["code"] == "INVALID_AVATAR_SOURCE"

    # Oversized >5.5s scan video must reject with 422 INVALID_AVATAR_SOURCE
    fake_vid = store.put_bytes("ws-1", "avatars/long.mp4", b"FTYPMP4MOCK", "video/mp4")
    monkeypatch.setattr(VolumetricHeadBuilder, "_probe_video_duration_sec", lambda self, path: 6.2)
    res_long = client.post(
        "/internal/avatar/depth-mesh",
        headers={"x-internal-token": "tok"},
        json={"workspace_id": "ws-1", "source_url": fake_vid, "source_kind": "SCAN_VIDEO"},
    )
    assert res_long.status_code == 422
    assert res_long.json()["detail"]["code"] == "INVALID_AVATAR_SOURCE"

    # Zero-face photo rejects with 422 INVALID_AVATAR_SOURCE
    blank_png = io.BytesIO()
    Image.new("RGB", (128, 128), (0, 0, 0)).save(blank_png, format="PNG")
    blank_uri = store.put_bytes("ws-1", "avatars/blank.png", blank_png.getvalue(), "image/png")
    res_no_face = client.post(
        "/internal/avatar/depth-mesh",
        headers={"x-internal-token": "tok"},
        json={
            "workspace_id": "ws-1",
            "source_url": blank_uri,
            "source_kind": "SELFIE_IMAGE",
            "require_face_detection": True,
        },
    )
    assert res_no_face.status_code == 422
    assert res_no_face.json()["detail"]["code"] == "INVALID_AVATAR_SOURCE"


def test_generates_limb_free_depth_grid_json_and_zero_bone_glb_from_selfie(tmp_path, monkeypatch):
    store_dir = tmp_path / "store"
    store = ArtifactStore(store_dir)
    portrait_uri = store.put_bytes("ws-1", "avatars/founder.png", _make_synthetic_portrait_png(), "image/png")

    monkeypatch.setattr(VolumetricHeadBuilder, "_detect_primary_head_box", lambda self, bgr: (64, 44, 128, 156))

    client = TestClient(
        create_app(IntelMediaSettings(internal_token="tok", sandbox_mode=True, artifact_dir=str(store_dir)))
    )
    res = client.post(
        "/internal/avatar/depth-mesh",
        headers={"x-internal-token": "tok"},
        json={"workspace_id": "ws-1", "source_url": portrait_uri, "source_kind": "SELFIE_IMAGE", "grid_size": 32},
    )
    assert res.status_code == 200
    body = res.json()
    assert body["zero_bones"] is True
    assert body["width"] == 32 and body["height"] == 32
    assert len(body["depth_grid"]) == 32 * 32
    assert all(0.0 <= d <= 1.0 for d in body["depth_grid"])
    assert body["mesh_json_url"].endswith(".mesh.json")
    assert body["glb_url"].endswith(".glb")

    glb_bytes = store.get_bytes(body["glb_url"])
    assert glb_bytes[:4] == b"glTF"
    json_len = struct.unpack("<I", glb_bytes[12:16])[0]
    gltf_json = json.loads(glb_bytes[20 : 20 + json_len].decode("utf-8"))
    assert "skins" not in gltf_json


def test_generates_floating_head_from_short_scan_video(tmp_path, monkeypatch):
    import shutil
    import subprocess

    assert shutil.which("ffmpeg") is not None
    vid_file = tmp_path / "scan_3s.mp4"
    portrait_file = tmp_path / "portrait.png"
    portrait_file.write_bytes(_make_synthetic_portrait_png())

    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-loop",
            "1",
            "-i",
            str(portrait_file),
            "-t",
            "2.0",
            "-r",
            "12",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            str(vid_file),
        ],
        check=True,
        shell=False,
    )

    store_dir = tmp_path / "store"
    store = ArtifactStore(store_dir)
    scan_uri = store.put_bytes("ws-1", "avatars/scan.mp4", vid_file.read_bytes(), "video/mp4")

    monkeypatch.setattr(VolumetricHeadBuilder, "_detect_primary_head_box", lambda self, bgr: (64, 44, 128, 156))
    client = TestClient(
        create_app(IntelMediaSettings(internal_token="tok", sandbox_mode=True, artifact_dir=str(store_dir)))
    )
    res = client.post(
        "/internal/avatar/depth-mesh",
        headers={"x-internal-token": "tok"},
        json={"workspace_id": "ws-1", "source_url": scan_uri, "source_kind": "SCAN_VIDEO", "grid_size": 24},
    )
    assert res.status_code == 200
    body = res.json()
    assert body["zero_bones"] is True
    assert len(body["depth_grid"]) == 24 * 24

