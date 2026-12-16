from __future__ import annotations

from fastapi import APIRouter, Request

from intel_media.avatar_depth.depth_builder import VolumetricHeadBuilder
from intel_media.models import AvatarDepthMeshRequest, AvatarDepthMeshResponse

router = APIRouter()


@router.post(
    "/internal/avatar/depth-mesh",
    response_model=AvatarDepthMeshResponse,
    response_model_exclude_none=True,
)
def build_avatar_depth_mesh(req: AvatarDepthMeshRequest, request: Request) -> AvatarDepthMeshResponse:
    builder = VolumetricHeadBuilder(
        settings=request.app.state.settings,
        store=request.app.state.artifact_store,
    )
    return builder.build(req)
