from __future__ import annotations

import hashlib
import uuid

from intel_media.config import IntelMediaSettings
from intel_media.creative_video.compositor import compose_branded_creative
from intel_media.creative_video.presets import CREATIVE_FORMAT_SPECS, PHOTO_STUDIO_PRESETS
from intel_media.creative_video.providers import ImageProviderCascade
from intel_media.models import CreativeRenderRequest, CreativeRenderResponse
from intel_media.storage import ArtifactStore


class CreativeRenderService:
    """Orchestrates BrandDNA prompt synthesis, provider cascade, WCAG Pillow compositing, and S3 storage."""

    def __init__(self, settings: IntelMediaSettings, store: ArtifactStore) -> None:
        self._settings = settings
        self._store = store
        self._cascade = ImageProviderCascade(settings)

    async def render(self, req: CreativeRenderRequest) -> CreativeRenderResponse:
        spec = CREATIVE_FORMAT_SPECS[req.format_id]
        preset = PHOTO_STUDIO_PRESETS.get(req.photo_style_id or "") if req.photo_style_id else None

        prompt_parts = [
            req.prompt_override or f"Editorial commercial visual for {req.brand_dna.brand_name}",
            f"Headline theme: {req.headline}",
            f"Tone: {req.brand_dna.tone_of_voice}",
        ]
        if preset is not None:
            prompt_parts.append(preset.prompt_suffix)

        palette = [*req.brand_dna.primary_colors, *req.brand_dna.secondary_colors]
        if preset is not None:
            palette = [preset.lighting_tint_hex, *palette]

        base_bytes, provider_used = await self._cascade.generate(
            prompt=". ".join(prompt_parts),
            width=spec.width,
            height=spec.height,
            prefer_runner_gpu=req.prefer_runner_gpu,
            runner_gpu_url=req.runner_gpu_url,
            palette=palette,
        )

        final_png, fg_hex, bg_hex, contrast = compose_branded_creative(
            base_image_bytes=base_bytes,
            width=spec.width,
            height=spec.height,
            brand_dna=req.brand_dna,
            headline=req.headline,
            subheadline=req.subheadline,
            cta=req.cta,
            grid_position=req.grid_position,
        )

        digest = hashlib.sha256(f"{req.format_id}:{req.headline}:{uuid.uuid4().hex}".encode("utf-8")).hexdigest()[:12]
        image_url = self._store.put_bytes(
            req.workspace_id,
            f"creatives/{req.format_id}-{digest}.png",
            final_png,
            "image/png",
        )

        return CreativeRenderResponse(
            image_url=image_url,
            provider_used=provider_used,
            width=spec.width,
            height=spec.height,
            format_id=req.format_id,
            photo_style_id=preset.style_id if preset else req.photo_style_id,
            foreground_hex=fg_hex,
            background_hex=bg_hex,
            wcag_contrast_ratio=contrast,
        )
