from __future__ import annotations

from fastapi import APIRouter, Request

from intel_media.models import ResearchHarvestRequest, ResearchHarvestResponse
from intel_media.research.harvester import ResearchHarvester

router = APIRouter()


@router.post(
    "/internal/research/harvest",
    response_model=ResearchHarvestResponse,
    response_model_exclude_none=True,
)
async def harvest_research(req: ResearchHarvestRequest, request: Request) -> ResearchHarvestResponse:
    harvester = ResearchHarvester(request.app.state.settings)
    return await harvester.harvest(req)
