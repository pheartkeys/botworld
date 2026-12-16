from __future__ import annotations

from typing import Any
import httpx

from intel_media.config import IntelMediaSettings
from intel_media.security import validate_relay_or_gpu_url


class RunnerCdpRelayClient:
    """Opt-in @botworld/runner local CDP relay client (--enable-local-cdp + signed relay token)."""

    def __init__(self, settings: IntelMediaSettings) -> None:
        self._settings = settings

    def _validate_relay_url(self, relay_url: str) -> str:
        return validate_relay_or_gpu_url(relay_url, self._settings)

    async def fetch_via_runner(
        self,
        relay_url: str,
        relay_token: str,
        channel: str,
        action: str,
        params: dict[str, Any],
    ) -> list[dict[str, Any]]:
        safe_url = self._validate_relay_url(relay_url)
        token = (relay_token or "").strip()
        if not token:
            raise PermissionError("Missing cdp_relay_token")

        payload = {
            "channel": channel,
            "action": action,
            "params": params,
        }
        headers = {
            "authorization": f"Bearer {token}",
            "content-type": "application/json",
        }
        async with httpx.AsyncClient(timeout=self._settings.request_timeout_sec) as client:
            resp = await client.post(safe_url, json=payload, headers=headers)
            if resp.status_code >= 400:
                raise httpx.HTTPStatusError(
                    f"Runner CDP relay returned HTTP {resp.status_code}",
                    request=httpx.Request("POST", safe_url),
                    response=resp,
                )
            data = resp.json()
        raw_items = data.get("items", []) if isinstance(data, dict) else []
        return [item for item in raw_items if isinstance(item, dict)]
