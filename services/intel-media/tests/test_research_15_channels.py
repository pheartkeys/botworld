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
    relayed_body = relayed.json()
    assert relayed_body["status"] == "OK"
    assert relayed_body["items"][0]["access_mode"] == "runner_cdp"
    assert "error_code" not in relayed_body
    assert "published_at" not in relayed_body["items"][0]


def test_research_limit_100_relay_ssrf_without_token_and_relay_error_handling(monkeypatch):
    client = TestClient(create_app(IntelMediaSettings(internal_token="tok", sandbox_mode=False)))

    # limit=100 is accepted (matching @botworld/shared); limit=101 is 422
    sbx_client = TestClient(create_app(IntelMediaSettings(internal_token="tok", sandbox_mode=True)))
    ok_100 = sbx_client.post(
        "/internal/research/harvest",
        headers={"x-internal-token": "tok"},
        json={"workspace_id": "ws-1", "channel": "web", "query": "ops", "limit": 100},
    )
    assert ok_100.status_code == 200
    too_high = sbx_client.post(
        "/internal/research/harvest",
        headers={"x-internal-token": "tok"},
        json={"workspace_id": "ws-1", "channel": "web", "query": "ops", "limit": 101},
    )
    assert too_high.status_code == 422

    # Invalid workspace_id rejected with 422
    bad_ws = sbx_client.post(
        "/internal/research/harvest",
        headers={"x-internal-token": "tok"},
        json={"workspace_id": "../escape", "channel": "web", "query": "ops"},
    )
    assert bad_ws.status_code == 422

    # Unsafe cdp_relay_url rejected with 400 UNSAFE_TARGET_URL even when cdp_relay_token is omitted
    for bad_relay in (
        "http://169.254.169.254/cdp",
        "http://127.0.0.1:6379/cdp",
        "https://user:pass@runner-relay.local/cdp",
        "file:///etc/passwd",
    ):
        res_bad_relay = client.post(
            "/internal/research/harvest",
            headers={"x-internal-token": "tok"},
            json={
                "workspace_id": "ws-1",
                "channel": "xiaohongshu",
                "query": "hooks",
                "cdp_relay_url": bad_relay,
            },
        )
        assert res_bad_relay.status_code == 400
        assert res_bad_relay.json()["detail"]["code"] == "UNSAFE_TARGET_URL"

    # Relay upstream 502 maps cleanly to ChannelResult(status="ERROR") instead of 500
    async def failing_relay_post(self, *args, **kwargs):
        return httpx.Response(502, json={"error": "bad gateway"})

    monkeypatch.setattr(httpx.AsyncClient, "post", failing_relay_post)
    relay_err = client.post(
        "/internal/research/harvest",
        headers={"x-internal-token": "tok"},
        json={
            "workspace_id": "ws-1",
            "channel": "xiaohongshu",
            "query": "hooks",
            "cdp_relay_url": "https://runner-relay.local/cdp/exec",
            "cdp_relay_token": "runner-cdp-jwt",
        },
    )
    assert relay_err.status_code == 200
    assert relay_err.json()["status"] == "ERROR"


async def _async_val(v):
    return v
