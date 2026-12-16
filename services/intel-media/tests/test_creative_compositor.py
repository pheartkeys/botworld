import io
from fastapi.testclient import TestClient
from PIL import Image

from intel_media.app import create_app
from intel_media.config import IntelMediaSettings
from intel_media.creative_video.compositor import pick_readable_text_color, wcag_contrast_ratio
from intel_media.creative_video.presets import CREATIVE_FORMAT_SPECS, PHOTO_STUDIO_PRESETS


def test_presets_and_wcag_contrast_guard():
    assert len(CREATIVE_FORMAT_SPECS) == 8
    assert len(PHOTO_STUDIO_PRESETS) == 30
    assert CREATIVE_FORMAT_SPECS["instagram_story"].width == 1080
    assert CREATIVE_FORMAT_SPECS["instagram_story"].height == 1920

    # White text on near-white background must automatically flip to dark ink (>= 4.5:1)
    safe_fg = pick_readable_text_color("#fafafa", preferred_hex="#ffffff")
    assert wcag_contrast_ratio(safe_fg, "#fafafa") >= 4.5

    # Dark text on near-black background must automatically flip to light ink (>= 4.5:1)
    safe_light = pick_readable_text_color("#0f172a", preferred_hex="#111827")
    assert wcag_contrast_ratio(safe_light, "#0f172a") >= 4.5


def test_renders_branded_creative_on_cpu_cascade_with_exact_platform_dimensions(tmp_path):
    client = TestClient(
        create_app(IntelMediaSettings(internal_token="tok", sandbox_mode=True, artifact_dir=str(tmp_path)))
    )
    res = client.post(
        "/internal/creative/render",
        headers={"x-internal-token": "tok"},
        json={
            "workspace_id": "ws-1",
            "mode": "PHOTO_STUDIO",
            "format_id": "instagram_story",
            "photo_style_id": "studio_clean_marble",
            "prefer_runner_gpu": True,  # no GPU online -> falls back cleanly to CPU cascade
            "brand_dna": {
                "url": "https://acme.example",
                "brand_name": "Acme Flow",
                "primary_colors": ["#fafafa", "#38bdf8"],
                "secondary_colors": ["#0f172a"],
                "fonts": ["Inter"],
                "tone_of_voice": "Direct",
                "key_messages": ["Zero manual handoffs"],
            },
            "headline": "Ship Ops 3x Faster",
            "cta": "Run Audit",
            "grid_position": "bottom_left",
        },
    )
    assert res.status_code == 200
    body = res.json()
    assert body["provider_used"] == "CPU_SYNTHETIC_FALLBACK"
    assert body["width"] == 1080 and body["height"] == 1920
    assert body["wcag_contrast_ratio"] >= 4.5
    raw = (tmp_path / "ws-1" / body["image_url"].split("ws-1/", 1)[1]).read_bytes()
    img = Image.open(io.BytesIO(raw))
    assert img.size == (1080, 1920)


def test_accepts_brand_campaign_center_left_omits_nulls_and_blocks_unsafe_runner_gpu_url(tmp_path):
    client = TestClient(
        create_app(IntelMediaSettings(internal_token="tok", sandbox_mode=True, artifact_dir=str(tmp_path)))
    )
    brand_dna = {
        "url": "https://acme.example",
        "brand_name": "Acme Flow",
        "primary_colors": ["#0f172a", "#38bdf8"],
        "secondary_colors": ["#f8fafc"],
        "fonts": ["Inter"],
        "tone_of_voice": "Direct",
        "key_messages": ["Zero manual handoffs"],
    }

    for pos in ("center_left", "center_right"):
        ok_res = client.post(
            "/internal/creative/render",
            headers={"x-internal-token": "tok"},
            json={
                "workspace_id": "ws-1",
                "mode": "BRAND_CAMPAIGN",
                "format_id": "linkedin_post",
                "brand_dna": brand_dna,
                "headline": "Operational Excellence",
                "grid_position": pos,
            },
        )
        assert ok_res.status_code == 200
        payload = ok_res.json()
        assert "photo_style_id" not in payload
        assert all(v is not None for v in payload.values())

    for unsafe_gpu in (
        "http://169.254.169.254/latest/meta-data",
        "file:///etc/passwd",
        "http://127.0.0.1:5432/gpu",
        "https://user:pass@runner-relay.local/gpu",
    ):
        bad_res = client.post(
            "/internal/creative/render",
            headers={"x-internal-token": "tok"},
            json={
                "workspace_id": "ws-1",
                "mode": "BRAND_CAMPAIGN",
                "format_id": "x_post",
                "prefer_runner_gpu": True,
                "runner_gpu_url": unsafe_gpu,
                "brand_dna": brand_dna,
                "headline": "Blocked GPU SSRF",
            },
        )
        assert bad_res.status_code == 400
        assert bad_res.json()["detail"]["code"] == "UNSAFE_TARGET_URL"

