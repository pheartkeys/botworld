"""
BrandDNA Extractor for BotWorld Intel-Media Foundry.

Permissive Reference Attribution:
BrandDNA schema conventions (primary/secondary hex palette, typography stack, tone of voice,
and key messaging pillars) adapted with reference to Open-Pomelli (MIT License).
"""

from __future__ import annotations

import hashlib
import io
import re
import urllib.parse
from PIL import Image

from intel_media.brand_dna.scraper import PlaywrightBrandScraper, ScrapedBrandPage
from intel_media.config import IntelMediaSettings
from intel_media.models import BrandDnaExtractRequest, BrandDnaProfile
from intel_media.security import sanitize_untrusted_text, validate_safe_public_url
from intel_media.storage import ArtifactStore

_DEFAULT_PRIMARY_COLORS = ["#0f172a", "#2563eb"]
_DEFAULT_SECONDARY_COLORS = ["#38bdf8"]
_DEFAULT_FONTS = ["Inter"]
_GENERIC_FONT_FAMILIES = frozenset(
    {"serif", "sans-serif", "monospace", "cursive", "fantasy", "system-ui", "ui-sans-serif", "ui-monospace"}
)
_HEX6_RE = re.compile(r"^#[0-9a-fA-F]{6}$")
_HEX3_RE = re.compile(r"^#([0-9a-fA-F])([0-9a-fA-F])([0-9a-fA-F])$")
_HEX8_RE = re.compile(r"^#([0-9a-fA-F]{6})([0-9a-fA-F]{2})$")
_RGB_RE = re.compile(
    r"^rgba?\(\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*[, ]\s*(\d{1,3})(?:\s*[,/]\s*([0-9.]+))?\s*\)$",
    re.IGNORECASE,
)
_TITLE_SPLIT_RE = re.compile(r"\s+(?:—|–|-|\||:|·)\s+")


def normalize_css_color_to_hex(raw: str) -> str | None:
    token = (raw or "").strip()
    if not token:
        return None
    if _HEX6_RE.fullmatch(token):
        return token.lower()
    m3 = _HEX3_RE.fullmatch(token)
    if m3:
        r, g, b = m3.groups()
        return f"#{r}{r}{g}{g}{b}{b}".lower()
    m8 = _HEX8_RE.fullmatch(token)
    if m8:
        rgb_part, alpha_hex = m8.groups()
        if int(alpha_hex, 16) == 0:
            return None
        return f"#{rgb_part.lower()}"
    m_rgb = _RGB_RE.fullmatch(token)
    if m_rgb:
        r_s, g_s, b_s, a_s = m_rgb.groups()
        if a_s is not None:
            try:
                if float(a_s) <= 0.02:
                    return None
            except ValueError:
                return None
        r = max(0, min(255, int(r_s)))
        g = max(0, min(255, int(g_s)))
        b = max(0, min(255, int(b_s)))
        return f"#{r:02x}{g:02x}{b:02x}"
    return None


def _derive_brand_name(title: str, url: str) -> str:
    clean_title = sanitize_untrusted_text(title, max_len=160)
    if clean_title:
        head = _TITLE_SPLIT_RE.split(clean_title, maxsplit=1)[0].strip()
        if head:
            return head[:80]
    host = (urllib.parse.urlsplit(url).hostname or "Brand").lower().rstrip(".")
    for prefix in ("www.", "app.", "get.", "try."):
        if host.startswith(prefix):
            host = host[len(prefix) :]
    stem = host.split(".", 1)[0].replace("-", " ").replace("_", " ").strip()
    return stem.title() if stem else "Brand"


def _normalize_fonts(raw_fonts: list[str]) -> list[str]:
    specific: list[str] = []
    seen: set[str] = set()
    for f in raw_fonts:
        cleaned = sanitize_untrusted_text(f.strip(" '\""), max_len=64)
        if not cleaned:
            continue
        low = cleaned.lower()
        if low in _GENERIC_FONT_FAMILIES or low in seen:
            continue
        seen.add(low)
        specific.append(cleaned)
    return specific[:4] if specific else list(_DEFAULT_FONTS)


def _infer_tone_of_voice(scraped: ScrapedBrandPage) -> str:
    corpus = f"{scraped.title} {scraped.meta_description} {' '.join(scraped.headings)} {scraped.body_excerpt}".lower()
    if any(k in corpus for k in ("enterprise", "compliance", "soc2", "governance", "security")):
        return "Authoritative & Enterprise"
    if any(k in corpus for k in ("faster", "ship", "automated", "ops", "benchmark", "trusted")):
        return "Direct & Outcome-Driven"
    if any(k in corpus for k in ("playful", "creator", "magic", "delight")):
        return "Energetic & Creative"
    return "Direct"


def _fallback_png_bytes() -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (64, 36), (15, 23, 42)).save(buf, format="PNG")
    return buf.getvalue()


class BrandDnaExtractor:
    """Synthesizes normalized BrandDnaProfile records from scraped web pages."""

    def __init__(
        self,
        settings: IntelMediaSettings,
        store: ArtifactStore,
        scraper: PlaywrightBrandScraper | None = None,
    ) -> None:
        self._settings = settings
        self._store = store
        self._scraper = scraper or PlaywrightBrandScraper(settings)

    async def extract(self, req: BrandDnaExtractRequest) -> BrandDnaProfile:
        safe_url = validate_safe_public_url(req.url)
        scraped = await self._scraper.scrape_url(safe_url)

        palette: list[str] = []
        for raw_c in scraped.css_colors:
            hex_c = normalize_css_color_to_hex(raw_c)
            if hex_c and hex_c not in palette:
                palette.append(hex_c)

        if len(palette) >= 2:
            primary_colors = palette[:2]
            secondary_colors = palette[2:6] or list(_DEFAULT_SECONDARY_COLORS)
        elif len(palette) == 1:
            fallback_second = "#2563eb" if palette[0] != "#2563eb" else "#0f172a"
            primary_colors = [palette[0], fallback_second]
            secondary_colors = list(_DEFAULT_SECONDARY_COLORS)
        else:
            primary_colors = list(_DEFAULT_PRIMARY_COLORS)
            secondary_colors = list(_DEFAULT_SECONDARY_COLORS)

        fonts = _normalize_fonts(scraped.fonts)
        brand_name = _derive_brand_name(scraped.title, safe_url)
        tagline = sanitize_untrusted_text(scraped.meta_description, max_len=200)

        key_messages: list[str] = []
        for candidate in [*scraped.headings, scraped.meta_description, scraped.body_excerpt]:
            text = sanitize_untrusted_text(candidate, max_len=180)
            if text and text not in key_messages:
                key_messages.append(text)
            if len(key_messages) >= 5:
                break
        if not key_messages:
            key_messages = [f"{brand_name} core offering"]

        host = re.sub(r"[^a-z0-9.-]+", "-", (urllib.parse.urlsplit(safe_url).hostname or "site").lower()).strip("-")
        digest = hashlib.sha256(safe_url.encode("utf-8")).hexdigest()[:12]
        png_bytes = scraped.screenshot_png if scraped.screenshot_png else _fallback_png_bytes()
        screenshot_url = self._store.put_bytes(
            req.workspace_id,
            f"brand-dna/{host}-{digest}.png",
            png_bytes,
            "image/png",
        )

        logo_url: str | None = None
        if scraped.logo_url:
            try:
                logo_url = validate_safe_public_url(scraped.logo_url)
            except Exception:
                logo_url = None

        return BrandDnaProfile(
            url=safe_url,
            brand_name=brand_name,
            tagline=tagline,
            primary_colors=primary_colors,
            secondary_colors=secondary_colors,
            fonts=fonts,
            tone_of_voice=_infer_tone_of_voice(scraped),
            key_messages=key_messages,
            logo_url=logo_url,
            screenshot_url=screenshot_url,
        )
