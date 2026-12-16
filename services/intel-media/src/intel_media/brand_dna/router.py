from __future__ import annotations

from fastapi import APIRouter, Request

from intel_media.brand_dna.extractor import BrandDnaExtractor
from intel_media.models import BrandDnaExtractRequest, BrandDnaProfile

router = APIRouter()


@router.post(
    "/internal/brand-dna/extract",
    response_model=BrandDnaProfile,
    response_model_exclude_none=True,
)
async def extract_brand_dna(req: BrandDnaExtractRequest, request: Request) -> BrandDnaProfile:
    extractor = BrandDnaExtractor(
        settings=request.app.state.settings,
        store=request.app.state.artifact_store,
    )
    return await extractor.extract(req)
