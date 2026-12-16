from __future__ import annotations

from intel_media.config import IntelMediaSettings
from intel_media.models import ResearchHarvestRequest, ResearchHarvestResponse, ResearchItem
from intel_media.research.channels import CHANNEL_REGISTRY
from intel_media.security import sanitize_untrusted_text, validate_relay_or_gpu_url, validate_safe_public_url


class ResearchHarvester:
    """Orchestrates cookie-free 15-channel research retrieval, SSRF checks, and deduplication."""

    def __init__(self, settings: IntelMediaSettings) -> None:
        self._settings = settings

    async def harvest(self, req: ResearchHarvestRequest) -> ResearchHarvestResponse:
        if req.target_url:
            validate_safe_public_url(req.target_url)
        if (req.cdp_relay_url or "").strip():
            validate_relay_or_gpu_url(req.cdp_relay_url or "", self._settings)

        adapter = CHANNEL_REGISTRY[req.channel]
        result = await adapter.fetch(req, self._settings)

        seen_urls: set[str] = set()
        deduped: list[ResearchItem] = []
        for item in result.items:
            norm_url = item.url.strip()
            if not norm_url or norm_url in seen_urls:
                continue
            seen_urls.add(norm_url)
            deduped.append(
                item.model_copy(
                    update={
                        "url": norm_url,
                        "title": sanitize_untrusted_text(item.title, max_len=240),
                        "summary": sanitize_untrusted_text(item.summary, max_len=1200),
                    }
                )
            )
            if len(deduped) >= req.limit:
                break

        return ResearchHarvestResponse(
            workspace_id=req.workspace_id,
            channel=req.channel,
            status=result.status,
            error_code=result.error_code,
            message=result.message,
            items=deduped,
        )
