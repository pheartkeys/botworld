from __future__ import annotations

from fastapi import APIRouter, Request

from intel_media.creative_video.creative_service import CreativeRenderService
from intel_media.creative_video.shorts_clipper import ShortsClipperService
from intel_media.models import (
    CreativeRenderRequest,
    CreativeRenderResponse,
    VideoClipAndScoreRequest,
    VideoClipAndScoreResponse,
)

router = APIRouter()


@router.post(
    "/internal/creative/render",
    response_model=CreativeRenderResponse,
    response_model_exclude_none=True,
)
async def render_creative(req: CreativeRenderRequest, request: Request) -> CreativeRenderResponse:
    svc = CreativeRenderService(
        settings=request.app.state.settings,
        store=request.app.state.artifact_store,
    )
    return await svc.render(req)


@router.post(
    "/internal/video/clip-and-score",
    response_model=VideoClipAndScoreResponse,
    response_model_exclude_none=True,
)
def clip_and_score_video(req: VideoClipAndScoreRequest, request: Request) -> VideoClipAndScoreResponse:
    svc = ShortsClipperService(
        settings=request.app.state.settings,
        store=request.app.state.artifact_store,
    )
    return svc.clip_and_score(req)
