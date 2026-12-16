from __future__ import annotations

import base64
import hashlib
import io
import urllib.parse
import httpx
import numpy as np
from PIL import Image, ImageDraw

from intel_media.config import IntelMediaSettings
from intel_media.security import validate_safe_public_url

PROVIDER_CASCADE_ORDER: tuple[str, ...] = (
    "RUNNER_LOCAL_GPU",
    "IMAGEN",
    "OPENAI_GPT_IMAGE_1",
    "FLUX",
    "MUAPI",
    "CPU_SYNTHETIC_FALLBACK",
)


def _hex_to_rgb(hex_color: str, fallback: tuple[int, int, int] = (15, 23, 42)) -> tuple[int, int, int]:
    c = (hex_color or "").strip().lstrip("#")
    if len(c) == 6:
        try:
            return int(c[0:2], 16), int(c[2:4], 16), int(c[4:6], 16)
        except ValueError:
            return fallback
    return fallback


def generate_cpu_synthetic_base(
    prompt: str,
    width: int,
    height: int,
    palette: list[str] | None = None,
) -> bytes:
    """Fast deterministic NumPy + Pillow studio backdrop generator requiring zero GPU."""
    colors = palette or ["#0f172a", "#38bdf8", "#1e293b"]
    c0 = np.array(_hex_to_rgb(colors[0], (15, 23, 42)), dtype=np.float32)
    c1 = np.array(_hex_to_rgb(colors[1] if len(colors) > 1 else "#38bdf8", (56, 189, 248)), dtype=np.float32)
    c2 = np.array(_hex_to_rgb(colors[2] if len(colors) > 2 else "#1e293b", (30, 41, 59)), dtype=np.float32)

    digest = hashlib.sha256(prompt.encode("utf-8")).digest()
    cx_norm = 0.28 + (digest[0] / 255.0) * 0.44
    cy_norm = 0.22 + (digest[1] / 255.0) * 0.36

    ys = np.linspace(0.0, 1.0, height, dtype=np.float32)[:, None]
    xs = np.linspace(0.0, 1.0, width, dtype=np.float32)[None, :]

    diag = np.clip(0.65 * ys + 0.35 * xs, 0.0, 1.0)[..., None]
    radial_dist = np.sqrt((xs - cx_norm) ** 2 + (ys - cy_norm) ** 2)
    glow = np.exp(-3.5 * (radial_dist**2))[..., None]

    rgb = c0 * (1.0 - diag) + c2 * diag
    rgb = rgb * (1.0 - 0.52 * glow) + c1 * (0.52 * glow)
    arr = np.clip(rgb, 0, 255).astype(np.uint8)

    img = Image.fromarray(arr, mode="RGB")
    draw = ImageDraw.Draw(img, "RGBA")

    # Subtle studio geometric pedestal / specular ring accent
    ring_r = int(min(width, height) * 0.24)
    cx_px = int(width * cx_norm)
    cy_px = int(height * cy_norm)
    accent = (*_hex_to_rgb(colors[1] if len(colors) > 1 else "#38bdf8"), 48)
    draw.ellipse(
        (cx_px - ring_r, cy_px - ring_r, cx_px + ring_r, cy_px + ring_r),
        fill=accent,
        outline=(255, 255, 255, 72),
        width=max(2, min(width, height) // 360),
    )

    out = io.BytesIO()
    img.save(out, format="PNG")
    return out.getvalue()


class ImageProviderCascade:
    """Cascades RUNNER_LOCAL_GPU -> IMAGEN -> OPENAI_GPT_IMAGE_1 -> FLUX -> MUAPI -> CPU_SYNTHETIC_FALLBACK."""

    def __init__(self, settings: IntelMediaSettings) -> None:
        self._settings = settings

    def _validate_runner_gpu_url(self, url: str) -> str:
        parts = urllib.parse.urlsplit(url.strip())
        host = (parts.hostname or "").lower().rstrip(".")
        if parts.scheme.lower() in {"http", "https"} and host in {
            h.lower() for h in self._settings.allowed_relay_hosts
        }:
            return url.strip()
        return validate_safe_public_url(url, strict_dns=True)

    async def _try_json_image_endpoint(
        self,
        url: str,
        headers: dict[str, str],
        payload: dict[str, object],
    ) -> bytes | None:
        async with httpx.AsyncClient(timeout=min(self._settings.request_timeout_sec, 6.0)) as client:
            resp = await client.post(url, json=payload, headers=headers)
            if resp.status_code >= 400:
                return None
            if resp.headers.get("content-type", "").startswith("image/"):
                return resp.content
            body = resp.json()
            b64 = (
                body.get("image_base64")
                or ((body.get("data") or [{}])[0].get("b64_json") if isinstance(body.get("data"), list) else None)
                or ((body.get("predictions") or [{}])[0].get("bytesBase64Encoded") if isinstance(body.get("predictions"), list) else None)
            )
            if isinstance(b64, str) and b64:
                return base64.b64decode(b64)
        return None

    async def generate(
        self,
        prompt: str,
        width: int,
        height: int,
        prefer_runner_gpu: bool = False,
        runner_gpu_url: str | None = None,
        palette: list[str] | None = None,
    ) -> tuple[bytes, str]:
        # Tier 1: Optional @botworld/runner local GPU offload
        effective_gpu_url = (runner_gpu_url or self._settings.runner_gpu_url or "").strip()
        if prefer_runner_gpu and effective_gpu_url:
            try:
                safe_gpu_url = self._validate_runner_gpu_url(effective_gpu_url)
                raw = await self._try_json_image_endpoint(
                    safe_gpu_url,
                    headers={"content-type": "application/json"},
                    payload={"prompt": prompt, "width": width, "height": height},
                )
                if raw:
                    return raw, "RUNNER_LOCAL_GPU"
            except Exception:
                pass

        # Tiers 2-5: Cloud BYOK / aggregator providers when not in offline sandbox_mode
        if not self._settings.sandbox_mode:
            cloud_tiers: tuple[tuple[str, str | None, str, dict[str, str], dict[str, object]], ...] = (
                (
                    "IMAGEN",
                    self._settings.google_api_key,
                    "https://generativelanguage.googleapis.com/v1beta/models/imagen-3.0-generate-002:predict",
                    {"x-goog-api-key": self._settings.google_api_key or ""},
                    {"instances": [{"prompt": prompt}], "parameters": {"sampleCount": 1}},
                ),
                (
                    "OPENAI_GPT_IMAGE_1",
                    self._settings.openai_api_key,
                    "https://api.openai.com/v1/images/generations",
                    {"authorization": f"Bearer {self._settings.openai_api_key or ''}"},
                    {"model": "gpt-image-1", "prompt": prompt, "size": "1024x1024"},
                ),
                (
                    "FLUX",
                    self._settings.flux_api_key,
                    "https://api.bfl.ml/v1/flux-pro-1.1",
                    {"x-key": self._settings.flux_api_key or ""},
                    {"prompt": prompt, "width": width, "height": height},
                ),
                (
                    "MUAPI",
                    self._settings.muapi_api_key,
                    "https://api.muapi.ai/v1/images/generations",
                    {"authorization": f"Bearer {self._settings.muapi_api_key or ''}"},
                    {"prompt": prompt, "width": width, "height": height},
                ),
            )
            for provider_name, api_key, endpoint, headers, payload in cloud_tiers:
                if not api_key:
                    continue
                try:
                    raw = await self._try_json_image_endpoint(endpoint, headers=headers, payload=payload)
                    if raw:
                        return raw, provider_name
                except Exception:
                    continue

        # Tier 6: Deterministic CPU synthetic fallback (always succeeds)
        return generate_cpu_synthetic_base(prompt, width, height, palette=palette), "CPU_SYNTHETIC_FALLBACK"
