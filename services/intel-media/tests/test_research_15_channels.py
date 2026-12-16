import httpx
from fastapi.testclient import TestClient

from intel_media.app import create_app
from intel_media.config import IntelMediaSettings
from intel_media.models import RESEARCH_CHANNELS
from intel_media.research.channels import CHANNEL_REGISTRY


def test_all_15_channels_registered_and_cookie_free_web_github_reddit_work_in_sandbox():
    assert tuple(CHANNEL_REGISTRY.keys()) == RESEARCH_CHANNELS
    client = TestClient(create_app(IntelMediaSettings(internal_token="tok", sandbox_mode=True)))

    for ch in ("web", "github", "reddit", "twitter", "youtube", "bilibili", "xiaoyuzhou", "xueqiu", "v2ex"):
        res = client.post(
            "/internal/research/harvest",
            headers={"x-internal-token": "tok"},
            json={"workspace_id": "ws-1", "channel": ch, "query": "autonomous outbound", "limit": 2},
        )
        assert res.status_code == 200
        body = res.json()
        assert body["channel"] == ch
        assert body["status"] == "OK"
        assert len(body["items"]) >= 1
        assert body["items"][0]["access_mode"] == "sandbox"


def test_cookie_gated_channel_requires_opt_in_cdp_relay_and_succeeds_with_runner_relay(monkeypatch):
    # Disable sandbox fallback to verify live fail-closed behavior on cookie-gated channel
    client = TestClient(create_app(IntelMediaSettings(internal_token="tok", sandbox_mode=False)))

    # Without opt-in runner CDP relay -> structured NEED_LOGIN
    blocked = client.post(
        "/internal/research/harvest",
        headers={"x-internal-token": "tok"},
        json={"workspace_id": "ws-1", "channel": "xiaohongshu", "query": "b2b growth"},
    )
    assert blocked.status_code == 200
    assert blocked.json()["status"] == "NEED_LOGIN"
    assert blocked.json()["error_code"] == "CDP_OPT_IN_REQUIRED"

    for gated in ("boss", "opencli_site"):
        res_gated = client.post(
            "/internal/research/harvest",
            headers={"x-internal-token": "tok"},
            json={"workspace_id": "ws-1", "channel": gated, "query": "ops lead"},
        )
        assert res_gated.status_code == 200
        assert res_gated.json()["status"] == "NEED_LOGIN"
        assert res_gated.json()["error_code"] == "CDP_OPT_IN_REQUIRED"

    # SSRF target on web channel still rejected with 400 UNSAFE_TARGET_URL
    ssrf = client.post(
        "/internal/research/harvest",
        headers={"x-internal-token": "tok"},
        json={"workspace_id": "ws-1", "channel": "web", "target_url": "http://169.254.169.254/latest"},
    )
    assert ssrf.status_code == 400
    assert ssrf.json()["detail"]["code"] == "UNSAFE_TARGET_URL"

    # With opt-in runner CDP relay -> relays via signed token cleanly
    def mock_post(url, json=None, headers=None, timeout=None):
        assert headers["authorization"] == "Bearer runner-cdp-jwt"
        return httpx.Response(
            200,
            json={
                "items": [
                    {
                        "url": "https://xiaohongshu.com/explore/1",
                        "title": "SaaS Launch Playbook",
                        "summary": "Top hooks",
                    }
                ]
            },
        )

    monkeypatch.setattr(httpx.AsyncClient, "post", lambda self, *a, **kw: _async_val(mock_post(*a, **kw)))
    relayed = client.post(
        "/internal/research/harvest",
        headers={"x-internal-token": "tok"},
        json={
            "workspace_id": "ws-1",
            "channel": "xiaohongshu",
            "query": "saas hooks",
            "cdp_relay_url": "https://runner-relay.local/cdp/exec",
            "cdp_relay_token": "runner-cdp-jwt",
        },
    )
    assert relayed.status_code == 200
    assert relayed.json()["status"] == "OK"
    assert relayed.json()["items"][0]["access_mode"] == "runner_cdp"


async def _async_val(v):
    return v
