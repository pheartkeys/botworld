from __future__ import annotations

from fastapi import Depends, FastAPI, Request
from fastapi.responses import JSONResponse

from intel_media.avatar_depth.router import router as avatar_depth_router
from intel_media.brand_dna.router import router as brand_dna_router
from intel_media.config import IntelMediaSettings
from intel_media.creative_video.router import router as creative_video_router
from intel_media.outbound_gate.router import router as outbound_gate_router
from intel_media.research.router import router as research_router
from intel_media.security import (
    ArtifactNotFoundError,
    CrossWorkspaceArtifactError,
    InvalidAvatarSourceError,
    InvalidMediaSourceError,
    UnsafeTargetUrlError,
    require_internal_token,
)
from intel_media.storage import ArtifactStore


def create_app(settings: IntelMediaSettings | None = None) -> FastAPI:
    effective_settings = settings or IntelMediaSettings()
    app = FastAPI(title="BotWorld Intel-Media Worker", version="0.1.0")
    app.state.settings = effective_settings
    app.state.artifact_store = ArtifactStore(effective_settings.artifact_dir)

    @app.exception_handler(UnsafeTargetUrlError)
    async def _handle_unsafe_url(_request: Request, exc: UnsafeTargetUrlError) -> JSONResponse:
        return JSONResponse(
            status_code=400,
            content={"detail": {"code": exc.code, "message": str(exc)}},
        )

    @app.exception_handler(CrossWorkspaceArtifactError)
    async def _handle_cross_ws(_request: Request, exc: CrossWorkspaceArtifactError) -> JSONResponse:
        return JSONResponse(
            status_code=403,
            content={"detail": {"code": exc.code, "message": str(exc)}},
        )

    @app.exception_handler(ArtifactNotFoundError)
    async def _handle_artifact_not_found(_request: Request, exc: ArtifactNotFoundError) -> JSONResponse:
        return JSONResponse(
            status_code=404,
            content={"detail": {"code": exc.code, "message": str(exc)}},
        )

    @app.exception_handler(InvalidAvatarSourceError)
    async def _handle_invalid_avatar(_request: Request, exc: InvalidAvatarSourceError) -> JSONResponse:
        return JSONResponse(
            status_code=422,
            content={"detail": {"code": exc.code, "message": str(exc)}},
        )

    @app.exception_handler(InvalidMediaSourceError)
    async def _handle_invalid_media(_request: Request, exc: InvalidMediaSourceError) -> JSONResponse:
        return JSONResponse(
            status_code=422,
            content={"detail": {"code": exc.code, "message": str(exc)}},
        )

    @app.get("/healthz")
    async def healthz() -> dict[str, str]:
        return {"status": "ok", "service": "intel-media"}

    internal_deps = [Depends(require_internal_token)]
    app.include_router(research_router, dependencies=internal_deps)
    app.include_router(brand_dna_router, dependencies=internal_deps)
    app.include_router(creative_video_router, dependencies=internal_deps)
    app.include_router(avatar_depth_router, dependencies=internal_deps)
    app.include_router(outbound_gate_router, dependencies=internal_deps)

    return app
