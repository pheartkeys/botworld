from __future__ import annotations

import os
import tempfile
from pydantic import BaseModel, Field


def _env_bool(name: str, default: bool = False) -> bool:
    raw = os.environ.get(name)
    if raw is None:
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


class IntelMediaSettings(BaseModel):
    """Runtime settings for the BotWorld intel-media FastAPI worker."""

    internal_token: str = Field(
        default_factory=lambda: os.environ.get("INTEL_MEDIA_INTERNAL_TOKEN", "dev-internal-token")
    )
    sandbox_mode: bool = Field(
        default_factory=lambda: _env_bool("INTEL_MEDIA_SANDBOX_MODE", False)
    )
    artifact_dir: str = Field(
        default_factory=lambda: os.environ.get(
            "INTEL_MEDIA_ARTIFACT_DIR",
            os.path.join(tempfile.gettempdir(), "botworld-artifacts"),
        )
    )
    yunet_model_path: str = Field(
        default_factory=lambda: os.environ.get("INTEL_MEDIA_YUNET_MODEL_PATH", "")
    )
    depth_onnx_model_path: str = Field(
        default_factory=lambda: os.environ.get("INTEL_MEDIA_DEPTH_MODEL_PATH", "")
    )
    allowed_relay_hosts: tuple[str, ...] = (
        "127.0.0.1",
        "localhost",
        "runner-relay.local",
    )
    allowed_relay_ports: tuple[int, ...] = (
        443,
        3000,
        4100,
        7860,
        8000,
        8080,
        8188,
        9222,
    )
    request_timeout_sec: float = 15.0
    enable_whisper: bool = Field(
        default_factory=lambda: _env_bool("INTEL_MEDIA_ENABLE_WHISPER", False)
    )
    whisper_model_size: str = Field(
        default_factory=lambda: os.environ.get("INTEL_MEDIA_WHISPER_MODEL", "tiny")
    )
    runner_gpu_url: str | None = Field(
        default_factory=lambda: os.environ.get("INTEL_MEDIA_RUNNER_GPU_URL")
    )
    google_api_key: str | None = Field(
        default_factory=lambda: os.environ.get("GOOGLE_API_KEY")
    )
    openai_api_key: str | None = Field(
        default_factory=lambda: os.environ.get("OPENAI_API_KEY")
    )
    flux_api_key: str | None = Field(
        default_factory=lambda: os.environ.get("FLUX_API_KEY")
    )
    muapi_api_key: str | None = Field(
        default_factory=lambda: os.environ.get("MUAPI_API_KEY")
    )
