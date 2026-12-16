"""
8 Platform Creative Format Specs & 30 AI Photo Studio Presets (6 categories x 5 styles).

Permissive Reference Attribution:
Platform aspect ratios and 6x5 photo studio preset matrix adapted with reference to
Open-Pomelli (MIT License).
"""

from __future__ import annotations

from dataclasses import dataclass

from intel_media.models import CREATIVE_FORMATS, CreativeFormatId


@dataclass(frozen=True, slots=True)
class CreativeFormatSpec:
    format_id: CreativeFormatId
    label: str
    width: int
    height: int
    aspect_ratio: str


@dataclass(frozen=True, slots=True)
class PhotoStudioPreset:
    style_id: str
    category: str
    label: str
    prompt_suffix: str
    lighting_tint_hex: str


CREATIVE_FORMAT_SPECS: dict[CreativeFormatId, CreativeFormatSpec] = {
    "instagram_feed": CreativeFormatSpec("instagram_feed", "Instagram Feed (1:1)", 1080, 1080, "1:1"),
    "instagram_story": CreativeFormatSpec("instagram_story", "Instagram Story / Reel (9:16)", 1080, 1920, "9:16"),
    "linkedin_post": CreativeFormatSpec("linkedin_post", "LinkedIn Post (1.91:1)", 1200, 627, "1.91:1"),
    "facebook_ad": CreativeFormatSpec("facebook_ad", "Facebook Feed Ad (1.91:1)", 1200, 628, "1.91:1"),
    "x_post": CreativeFormatSpec("x_post", "X / Twitter Card (16:9)", 1600, 900, "16:9"),
    "web_banner": CreativeFormatSpec("web_banner", "Hero Web Banner (3:1)", 1440, 480, "3:1"),
    "email_header": CreativeFormatSpec("email_header", "Email Campaign Header (3:1)", 1200, 400, "3:1"),
    "youtube_thumbnail": CreativeFormatSpec("youtube_thumbnail", "YouTube Thumbnail (16:9)", 1280, 720, "16:9"),
}

assert tuple(CREATIVE_FORMAT_SPECS.keys()) == CREATIVE_FORMATS

_PRESET_MATRIX: tuple[tuple[str, tuple[tuple[str, str, str, str], ...]], ...] = (
    (
        "studio",
        (
            ("studio_clean_marble", "Clean White Marble", "on polished Carrara marble pedestal, softbox key light", "#f1f5f9"),
            ("studio_soft_cyclorama", "Soft Seamless Cyclorama", "infinite matte studio cyclorama, diffused rim light", "#e2e8f0"),
            ("studio_dark_obsidian", "Dark Obsidian Plinth", "matte obsidian slate pedestal, dramatic edge highlight", "#0f172a"),
            ("studio_pastel_pedestal", "Pastel Geometric Plinth", "minimalist architectural pastel cylinder pedestal", "#fce7f3"),
            ("studio_architectural_concrete", "Brutalist Concrete", "smooth architectural cast concrete block, side daylight", "#cbd5e1"),
        ),
    ),
    (
        "lifestyle",
        (
            ("lifestyle_morning_desk", "Founder Morning Desk", "oak standing desk, morning window sunbeams, shallow DOF", "#fef3c7"),
            ("lifestyle_sunlit_loft", "Sunlit Design Loft", "airy industrial loft table, linen texture, warm bounce", "#ffedd5"),
            ("lifestyle_minimal_cafe", "Minimalist Espresso Bar", "travertine cafe counter, subtle bokeh background", "#f5f5f4"),
            ("lifestyle_modern_kitchen", "Modern Quartz Counter", "clean quartz island, indirect architectural daylight", "#f8fafc"),
            ("lifestyle_executive_lounge", "Executive Walnut Lounge", "walnut credenza, warm tungsten accent lamp", "#292524"),
        ),
    ),
    (
        "nature",
        (
            ("nature_moss_stone", "Nordic Moss & Basalt", "wet river basalt stone with velvet moss, misty forest light", "#14532d"),
            ("nature_desert_sandstone", "Warm Desert Sandstone", "sculpted red sandstone ridge, golden desert horizon", "#9a3412"),
            ("nature_rippled_water", "Zen Water Reflection", "shallow black reflective water surface with gentle ripples", "#0c4a6e"),
            ("nature_botanical_shadow", "Dappled Palm Shadow", "warm plaster wall with crisp tropical leaf shadows", "#ecfccb"),
            ("nature_alpine_mist", "Alpine Granite Mist", "crisp alpine granite slab above morning cloud inversion", "#cbd5e1"),
        ),
    ),
    (
        "editorial",
        (
            ("editorial_high_contrast", "Editorial Chiaroscuro", "hard optical snoot spotlight, crisp geometric shadow", "#18181b"),
            ("editorial_warm_film", "35mm Medium Format Film", "Kodak Portra warm grain, soft halation highlights", "#fde68a"),
            ("editorial_monochrome_ink", "Gallery Monochrome", "high-fashion monochrome silver gelatin studio lighting", "#27272a"),
            ("editorial_glass_prism", "Refractive Glass Prism", "optical crystal blocks casting subtle caustic rainbows", "#e0f2fe"),
            ("editorial_velvet_drape", "Deep Velvet Backdrop", "sculpted midnight velvet curtain, specular key light", "#1e1b4b"),
        ),
    ),
    (
        "tech",
        (
            ("tech_anodized_aluminum", "Anodized Machined Alloy", "CNC bead-blasted aluminum surface, cool LED strip", "#334155"),
            ("tech_blueprint_grid", "Precision Isometric Grid", "architectural drafting mat with subtle cyan micro-grid", "#0f172a"),
            ("tech_cyber_rimlight", "Dual Neon Rim Light", "dark carbon surface with cyan and amber dual rim lights", "#111827"),
            ("tech_frosted_acrylic", "Frosted Translucent Acrylic", "backlit frosted acrylic blocks, clean industrial design", "#e0f2fe"),
            ("tech_cleanroom_lab", "Precision Optical Lab", "white optical bench, crisp clinical overhead illumination", "#f8fafc"),
        ),
    ),
    (
        "seasonal",
        (
            ("seasonal_golden_hour", "Late Summer Golden Hour", "low-angle 5500K golden sunset flare, warm horizon", "#fed7aa"),
            ("seasonal_spring_bloom", "Fresh Spring Botanical", "dewy ceramic surface, soft blossom bokeh", "#fce7f3"),
            ("seasonal_summer_terrazzo", "Mediterranean Terrazzo", "sun-drenched terrazzo tile, crisp midday shadow", "#fef9c3"),
            ("seasonal_autumn_amber", "Autumn Amber Cedar", "smoked cedar wood, warm amber backlight", "#78350f"),
            ("seasonal_winter_frost", "Crystalline Winter Frost", "brushed ice crystal slab, cool arctic rim light", "#dbeafe"),
        ),
    ),
)

PHOTO_STUDIO_PRESETS: dict[str, PhotoStudioPreset] = {
    style_id: PhotoStudioPreset(
        style_id=style_id,
        category=category,
        label=label,
        prompt_suffix=prompt_suffix,
        lighting_tint_hex=tint_hex,
    )
    for category, entries in _PRESET_MATRIX
    for style_id, label, prompt_suffix, tint_hex in entries
}

assert len(PHOTO_STUDIO_PRESETS) == 30
