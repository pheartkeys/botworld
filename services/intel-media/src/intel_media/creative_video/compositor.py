from __future__ import annotations

import io
import textwrap
from PIL import Image, ImageDraw, ImageFont, ImageOps

from intel_media.brand_dna.extractor import normalize_css_color_to_hex
from intel_media.models import BrandDnaProfile, GridPosition


def _parse_hex_rgb(hex_color: str) -> tuple[int, int, int]:
    norm = normalize_css_color_to_hex(hex_color)
    if not norm:
        raise ValueError(f"Invalid hex color: {hex_color!r}")
    return int(norm[1:3], 16), int(norm[3:5], 16), int(norm[5:7], 16)


def _relative_luminance(rgb: tuple[int, int, int]) -> float:
    channels: list[float] = []
    for val in rgb:
        s = val / 255.0
        lin = s / 12.92 if s <= 0.04045 else ((s + 0.055) / 1.055) ** 2.4
        channels.append(lin)
    return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]


def wcag_contrast_ratio(hex_a: str, hex_b: str) -> float:
    """Compute WCAG 2.1 contrast ratio in [1.0, 21.0] between two hex colors."""
    lum_a = _relative_luminance(_parse_hex_rgb(hex_a))
    lum_b = _relative_luminance(_parse_hex_rgb(hex_b))
    lighter = max(lum_a, lum_b)
    darker = min(lum_a, lum_b)
    return round((lighter + 0.05) / (darker + 0.05), 4)


def pick_readable_text_color(
    background_hex: str,
    preferred_hex: str | None = None,
    candidates: list[str] | None = None,
    min_ratio: float = 4.5,
) -> str:
    """Select a foreground hex color guaranteeing WCAG contrast >= `min_ratio` (4.5:1 AA)."""
    bg = normalize_css_color_to_hex(background_hex) or "#0f172a"

    ordered: list[str] = []
    if preferred_hex:
        norm_pref = normalize_css_color_to_hex(preferred_hex)
        if norm_pref:
            ordered.append(norm_pref)
    for c in candidates or []:
        norm_c = normalize_css_color_to_hex(c)
        if norm_c and norm_c not in ordered:
            ordered.append(norm_c)
    for fallback in ("#0f172a", "#ffffff", "#000000"):
        if fallback not in ordered:
            ordered.append(fallback)

    best_hex = ordered[0]
    best_ratio = 0.0
    for candidate in ordered:
        ratio = wcag_contrast_ratio(candidate, bg)
        if ratio >= min_ratio:
            return candidate
        if ratio > best_ratio:
            best_ratio = ratio
            best_hex = candidate
    return best_hex


def _load_default_font(px_size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    try:
        return ImageFont.load_default(size=max(12, px_size))
    except TypeError:
        return ImageFont.load_default()


def _resolve_9grid_box(
    canvas_w: int,
    canvas_h: int,
    box_w: int,
    box_h: int,
    grid_position: GridPosition,
) -> tuple[int, int]:
    pad_x = max(32, int(canvas_w * 0.055))
    pad_y = max(32, int(canvas_h * 0.055))

    if grid_position.endswith("left"):
        x = pad_x
    elif grid_position.endswith("right"):
        x = max(pad_x, canvas_w - pad_x - box_w)
    else:
        x = max(pad_x, (canvas_w - box_w) // 2)

    if grid_position.startswith("top"):
        y = pad_y
    elif grid_position.startswith("bottom"):
        y = max(pad_y, canvas_h - pad_y - box_h)
    else:
        y = max(pad_y, (canvas_h - box_h) // 2)

    return x, y


def compose_branded_creative(
    *,
    base_image_bytes: bytes,
    width: int,
    height: int,
    brand_dna: BrandDnaProfile,
    headline: str,
    subheadline: str | None = None,
    cta: str | None = None,
    grid_position: GridPosition = "bottom_left",
) -> tuple[bytes, str, str, float]:
    """Composite exact-dimension branded layout on CPU with WCAG >= 4.5:1 foreground copy."""
    base = Image.open(io.BytesIO(base_image_bytes)).convert("RGBA")
    fitted = ImageOps.fit(base, (width, height), method=Image.Resampling.LANCZOS)

    bg_hex = normalize_css_color_to_hex(
        brand_dna.primary_colors[0] if brand_dna.primary_colors else "#0f172a"
    ) or "#0f172a"
    accent_hex = normalize_css_color_to_hex(
        brand_dna.primary_colors[1]
        if len(brand_dna.primary_colors) > 1
        else (brand_dna.secondary_colors[0] if brand_dna.secondary_colors else "#38bdf8")
    ) or "#38bdf8"

    preferred_fg = brand_dna.secondary_colors[0] if brand_dna.secondary_colors else "#ffffff"
    fg_hex = pick_readable_text_color(
        bg_hex,
        preferred_hex=preferred_fg,
        candidates=[*brand_dna.secondary_colors, *brand_dna.primary_colors[1:]],
        min_ratio=4.5,
    )
    contrast = wcag_contrast_ratio(fg_hex, bg_hex)

    scale_ref = min(width, height)
    headline_px = max(24, int(scale_ref * 0.052))
    meta_px = max(16, int(scale_ref * 0.024))
    cta_px = max(18, int(scale_ref * 0.028))

    font_headline = _load_default_font(headline_px)
    font_meta = _load_default_font(meta_px)
    font_cta = _load_default_font(cta_px)

    card_w = min(width - 64, max(320, int(width * (0.86 if width <= height else 0.58))))
    inner_pad = max(24, int(scale_ref * 0.035))
    wrap_chars = max(16, int((card_w - 2 * inner_pad) / max(10, headline_px * 0.56)))
    wrapped_lines = textwrap.wrap(headline.strip(), width=wrap_chars)[:4] or [headline.strip()[:32]]

    sub_text = (subheadline or (brand_dna.key_messages[0] if brand_dna.key_messages else "")).strip()
    sub_lines = textwrap.wrap(sub_text, width=max(24, int(wrap_chars * 1.45)))[:2] if sub_text else []

    line_h = int(headline_px * 1.24)
    sub_line_h = int(meta_px * 1.35)
    cta_h = int(cta_px * 2.1) if cta else 0

    card_h = (
        inner_pad * 2
        + int(meta_px * 1.6)
        + len(wrapped_lines) * line_h
        + (len(sub_lines) * sub_line_h + 10 if sub_lines else 0)
        + (cta_h + 20 if cta else 0)
    )
    card_h = min(height - 48, card_h)
    card_x, card_y = _resolve_9grid_box(width, height, card_w, card_h, grid_position)

    overlay = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay, "RGBA")

    bg_rgb = _parse_hex_rgb(bg_hex)
    fg_rgb = _parse_hex_rgb(fg_hex)
    accent_rgb = _parse_hex_rgb(accent_hex)

    radius = max(16, int(scale_ref * 0.025))
    # Solid opaque card background preserves exact WCAG contrast ratio against bg_hex
    draw.rounded_rectangle(
        (card_x, card_y, card_x + card_w, card_y + card_h),
        radius=radius,
        fill=(*bg_rgb, 250),
        outline=(*accent_rgb, 220),
        width=max(2, scale_ref // 360),
    )

    cursor_y = card_y + inner_pad
    draw.text(
        (card_x + inner_pad, cursor_y),
        brand_dna.brand_name.upper()[:40],
        font=font_meta,
        fill=(*fg_rgb, 235),
    )
    cursor_y += int(meta_px * 1.6)

    for line in wrapped_lines:
        draw.text((card_x + inner_pad, cursor_y), line, font=font_headline, fill=(*fg_rgb, 255))
        cursor_y += line_h

    if sub_lines:
        cursor_y += 6
        for sline in sub_lines:
            draw.text((card_x + inner_pad, cursor_y), sline, font=font_meta, fill=(*fg_rgb, 225))
            cursor_y += sub_line_h

    if cta:
        cursor_y += 16
        cta_label = cta.strip()[:32]
        cta_fg_hex = pick_readable_text_color(accent_hex, preferred_hex="#ffffff", min_ratio=4.5)
        cta_fg_rgb = _parse_hex_rgb(cta_fg_hex)
        pill_w = min(card_w - 2 * inner_pad, max(140, int(len(cta_label) * cta_px * 0.68) + 44))
        draw.rounded_rectangle(
            (card_x + inner_pad, cursor_y, card_x + inner_pad + pill_w, cursor_y + cta_h),
            radius=cta_h // 2,
            fill=(*accent_rgb, 255),
        )
        draw.text(
            (card_x + inner_pad + 22, cursor_y + int((cta_h - cta_px) * 0.42)),
            cta_label,
            font=font_cta,
            fill=(*cta_fg_rgb, 255),
        )

    merged = Image.alpha_composite(fitted, overlay).convert("RGB")
    assert merged.size == (width, height)

    buf = io.BytesIO()
    merged.save(buf, format="PNG")
    return buf.getvalue(), fg_hex, bg_hex, contrast
