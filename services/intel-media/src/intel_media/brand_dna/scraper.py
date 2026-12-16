from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from intel_media.config import IntelMediaSettings
from intel_media.security import UnsafeTargetUrlError, validate_safe_public_url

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


class PlaywrightBrandScraper:
    """Headless Chromium brand page scraper with per-request SSRF interception."""

    def __init__(self, settings: IntelMediaSettings | None = None) -> None:
        self._settings = settings or IntelMediaSettings()

    async def scrape_url(self, url: str) -> ScrapedBrandPage:
        safe_url = validate_safe_public_url(url, strict_dns=not self._settings.sandbox_mode)

        # Lazy import so module imports cleanly even before Chromium binaries are provisioned.
        from playwright.async_api import async_playwright

        async with async_playwright() as pw:
            browser = await pw.chromium.launch(headless=True)
            try:
                context = await browser.new_context(
                    viewport={"width": 1280, "height": 720},
                    user_agent="BotWorld-BrandDNA/0.1 (+https://botworld.local)",
                )
                page = await context.new_page()

                async def _guard_route(route: Any) -> None:
                    req_url = route.request.url
                    if req_url.startswith("data:"):
                        await route.continue_()
                        return
                    try:
                        validate_safe_public_url(req_url, strict_dns=True)
                    except UnsafeTargetUrlError:
                        await route.abort("blockedbyclient")
                        return
                    await route.continue_()

                await page.route("**/*", _guard_route)
                timeout_ms = int(self._settings.request_timeout_sec * 1000)
                await page.goto(safe_url, wait_until="domcontentloaded", timeout=timeout_ms)
                dom: dict[str, Any] = await page.evaluate(_DOM_EXTRACT_JS)
                screenshot_png = await page.screenshot(type="png", full_page=False)
            finally:
                await browser.close()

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
