from __future__ import annotations

from dataclasses import dataclass, field
import io
from typing import Any
import urllib.parse
from PIL import Image

from intel_media.config import IntelMediaSettings
from intel_media.security import UnsafeTargetUrlError, validate_safe_public_url

MAX_REDIRECT_HOPS = 3

_DOM_EXTRACT_JS = """
() => {
  const title = document.title || '';
  const metaEl =
    document.querySelector('meta[name="description"]') ||
    document.querySelector('meta[property="og:description"]');
  const metaDescription = metaEl ? (metaEl.getAttribute('content') || '') : '';

  const headings = Array.from(document.querySelectorAll('h1, h2'))
    .map((el) => (el.innerText || el.textContent || '').trim())
    .filter((t) => t.length > 0)
    .slice(0, 10);

  const bodyExcerpt = ((document.body && document.body.innerText) || '')
    .replace(/\\s+/g, ' ')
    .trim()
    .slice(0, 1200);

  const colorCounts = new Map();
  const fontCounts = new Map();
  const sampleNodes = Array.from(
    document.querySelectorAll('body, header, nav, main, section, h1, h2, h3, a, button')
  ).slice(0, 120);

  for (const el of sampleNodes) {
    const cs = window.getComputedStyle(el);
    for (const rawColor of [cs.backgroundColor, cs.color]) {
      if (rawColor && rawColor !== 'transparent' && rawColor !== 'rgba(0, 0, 0, 0)') {
        colorCounts.set(rawColor, (colorCounts.get(rawColor) || 0) + 1);
      }
    }
    if (cs.fontFamily) {
      const firstFont = cs.fontFamily.split(',')[0].replace(/['"]/g, '').trim();
      if (firstFont) {
        fontCounts.set(firstFont, (fontCounts.get(firstFont) || 0) + 1);
      }
    }
  }

  const cssColors = Array.from(colorCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([c]) => c)
    .slice(0, 12);

  const fonts = Array.from(fontCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([f]) => f)
    .slice(0, 6);

  const logoImg =
    document.querySelector('img[alt*="logo" i], img[src*="logo" i], header img') ||
    document.querySelector('link[rel*="icon"]');
  let logoUrl = null;
  if (logoImg) {
    logoUrl = logoImg.src || logoImg.href || null;
  }

  return {
    title,
    metaDescription,
    headings,
    bodyExcerpt,
    cssColors,
    fonts,
    logoUrl,
  };
}
"""


@dataclass(slots=True)
class ScrapedBrandPage:
    url: str
    title: str
    meta_description: str
    headings: list[str] = field(default_factory=list)
    body_excerpt: str = ""
    css_colors: list[str] = field(default_factory=list)
    fonts: list[str] = field(default_factory=list)
    logo_url: str | None = None
    screenshot_png: bytes = b""


def _build_sandbox_scraped_page(safe_url: str) -> ScrapedBrandPage:
    host = (urllib.parse.urlsplit(safe_url).hostname or "brand").lower().rstrip(".")
    for prefix in ("www.", "app.", "get.", "try."):
        if host.startswith(prefix):
            host = host[len(prefix) :]
    brand_title = host.split(".", 1)[0].replace("-", " ").replace("_", " ").strip().title() or "Brand"

    png_buf = io.BytesIO()
    Image.new("RGB", (320, 180), (15, 23, 42)).save(png_buf, format="PNG")
    return ScrapedBrandPage(
        url=safe_url,
        title=f"{brand_title} — Official Platform",
        meta_description=f"{brand_title} operational workflow and deliverable platform.",
        headings=[f"Ship Faster with {brand_title}", "Trusted Operational Automation"],
        body_excerpt=f"{brand_title} turns manual playbooks into measurable deliverables.",
        css_colors=["#0f172a", "#2563eb", "#38bdf8"],
        fonts=["Inter"],
        logo_url=None,
        screenshot_png=png_buf.getvalue(),
    )


class PlaywrightBrandScraper:
    """Headless Chromium brand page scraper with per-hop 3xx redirect SSRF interception."""

    def __init__(self, settings: IntelMediaSettings | None = None) -> None:
        self._settings = settings or IntelMediaSettings()

    async def _intercept_and_validate_route(
        self,
        route: Any,
        *,
        max_redirects: int = MAX_REDIRECT_HOPS,
    ) -> None:
        req_url: str = route.request.url
        is_nav = bool(getattr(route.request, "is_navigation_request", lambda: False)())

        if req_url.startswith("data:") and not is_nav:
            await route.continue_()
            return

        try:
            current_url = validate_safe_public_url(req_url, strict_dns=True)
        except UnsafeTargetUrlError:
            await route.abort("blockedbyclient")
            raise

        for hop in range(max_redirects + 1):
            fetch_kwargs: dict[str, Any] = {"max_redirects": 0}
            if hop > 0:
                fetch_kwargs["url"] = current_url
            resp = await route.fetch(**fetch_kwargs)

            if 300 <= resp.status < 400:
                headers = resp.headers or {}
                location = headers.get("location") or headers.get("Location")
                if not location:
                    await route.fulfill(response=resp)
                    return
                if hop >= max_redirects:
                    await route.abort("blockedbyclient")
                    raise UnsafeTargetUrlError("Exceeded maximum safe HTTP redirect hops")

                next_url = urllib.parse.urljoin(current_url, str(location).strip())
                try:
                    current_url = validate_safe_public_url(next_url, strict_dns=True)
                except UnsafeTargetUrlError:
                    await route.abort("blockedbyclient")
                    raise
                continue

            await route.fulfill(response=resp)
            return

    async def scrape_url(self, url: str) -> ScrapedBrandPage:
        safe_url = validate_safe_public_url(url, strict_dns=not self._settings.sandbox_mode)

        try:
            from playwright.async_api import async_playwright
        except ImportError:
            if self._settings.sandbox_mode:
                return _build_sandbox_scraped_page(safe_url)
            raise

        redirect_ssrf_exc: UnsafeTargetUrlError | None = None

        try:
            async with async_playwright() as pw:
                browser = await pw.chromium.launch(headless=True)
                try:
                    context = await browser.new_context(
                        viewport={"width": 1280, "height": 720},
                        user_agent="BotWorld-BrandDNA/0.1 (+https://botworld.local)",
                    )
                    page = await context.new_page()

                    async def _guard_route(route: Any) -> None:
                        nonlocal redirect_ssrf_exc
                        try:
                            await self._intercept_and_validate_route(route)
                        except UnsafeTargetUrlError as exc:
                            if redirect_ssrf_exc is None:
                                redirect_ssrf_exc = exc
                            return

                    await page.route("**/*", _guard_route)
                    timeout_ms = int(self._settings.request_timeout_sec * 1000)
                    await page.goto(safe_url, wait_until="domcontentloaded", timeout=timeout_ms)
                    if redirect_ssrf_exc is not None:
                        raise redirect_ssrf_exc
                    dom: dict[str, Any] = await page.evaluate(_DOM_EXTRACT_JS)
                    screenshot_png = await page.screenshot(type="png", full_page=False)
                finally:
                    await browser.close()
        except UnsafeTargetUrlError:
            raise
        except Exception:
            if redirect_ssrf_exc is not None:
                raise redirect_ssrf_exc
            if self._settings.sandbox_mode:
                return _build_sandbox_scraped_page(safe_url)
            raise

        if redirect_ssrf_exc is not None:
            raise redirect_ssrf_exc

        return ScrapedBrandPage(
            url=safe_url,
            title=str(dom.get("title") or ""),
            meta_description=str(dom.get("metaDescription") or ""),
            headings=[str(h) for h in (dom.get("headings") or []) if str(h).strip()],
            body_excerpt=str(dom.get("bodyExcerpt") or ""),
            css_colors=[str(c) for c in (dom.get("cssColors") or []) if str(c).strip()],
            fonts=[str(f) for f in (dom.get("fonts") or []) if str(f).strip()],
            logo_url=str(dom["logoUrl"]) if dom.get("logoUrl") else None,
            screenshot_png=screenshot_png,
        )
