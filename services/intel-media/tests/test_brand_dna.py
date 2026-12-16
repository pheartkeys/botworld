from fastapi.testclient import TestClient

from intel_media.app import create_app
from intel_media.brand_dna.scraper import PlaywrightBrandScraper, ScrapedBrandPage
from intel_media.config import IntelMediaSettings


def test_extracts_brand_dna_from_scraped_dom_and_stores_screenshot(tmp_path, monkeypatch):
    async def fake_scrape(self, url: str) -> ScrapedBrandPage:
        return ScrapedBrandPage(
            url=url,
            title="Acme Flow — Automated Ops",
            meta_description="Turn manual SOPs into measurable deliverables.",
            headings=["Ship Ops 3x Faster", "Trusted by 400 Teams"],
            body_excerpt="Visual operational processes and funnel testing in one platform.",
            css_colors=["#0f172a", "#38bdf8", "#f59e0b"],
            fonts=["Inter", "JetBrains Mono"],
            logo_url="https://acme.example/logo.svg",
            screenshot_png=b"\x89PNG\r\n\x1a\nMOCK",
        )

    monkeypatch.setattr(PlaywrightBrandScraper, "scrape_url", fake_scrape)
    client = TestClient(
        create_app(IntelMediaSettings(internal_token="tok", sandbox_mode=True, artifact_dir=str(tmp_path)))
    )

    res = client.post(
        "/internal/brand-dna/extract",
        headers={"x-internal-token": "tok"},
        json={"workspace_id": "ws-1", "url": "https://acme.example"},
    )
    assert res.status_code == 200
    dna = res.json()
    assert dna["brand_name"] == "Acme Flow"
    assert dna["primary_colors"] == ["#0f172a", "#38bdf8"]
    assert dna["secondary_colors"] == ["#f59e0b"]
    assert dna["fonts"] == ["Inter", "JetBrains Mono"]
    assert dna["screenshot_url"].startswith("s3://botworld-artifacts/ws-1/brand-dna/")
    assert len(dna["key_messages"]) >= 2


def test_canvas_spa_with_no_css_colors_falls_back_to_valid_hex_defaults_and_blocks_ssrf(tmp_path, monkeypatch):
    async def empty_scrape(self, url: str) -> ScrapedBrandPage:
        return ScrapedBrandPage(
            url=url,
            title="",
            meta_description="",
            headings=[],
            body_excerpt="",
            css_colors=[],
            fonts=[],
            logo_url=None,
            screenshot_png=b"\x89PNG\r\n\x1a\nMOCK",
        )

    monkeypatch.setattr(PlaywrightBrandScraper, "scrape_url", empty_scrape)
    client = TestClient(
        create_app(IntelMediaSettings(internal_token="tok", sandbox_mode=True, artifact_dir=str(tmp_path)))
    )

    ssrf = client.post(
        "/internal/brand-dna/extract",
        headers={"x-internal-token": "tok"},
        json={"workspace_id": "ws-1", "url": "http://127.0.0.1:9000/secret"},
    )
    assert ssrf.status_code == 400
    assert ssrf.json()["detail"]["code"] == "UNSAFE_TARGET_URL"

    res = client.post(
        "/internal/brand-dna/extract",
        headers={"x-internal-token": "tok"},
        json={"workspace_id": "ws-1", "url": "https://canvas-only.example"},
    )
    assert res.status_code == 200
    dna = res.json()
    assert all(c.startswith("#") and len(c) == 7 for c in dna["primary_colors"])
    assert len(dna["fonts"]) >= 1
