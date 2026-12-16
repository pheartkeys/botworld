import socket

import pytest
from fastapi.testclient import TestClient

from intel_media.app import create_app
from intel_media.config import IntelMediaSettings
from intel_media.models import RESEARCH_CHANNELS
from intel_media.security import UnsafeTargetUrlError, validate_safe_public_url
from intel_media.storage import ArtifactStore


def test_blocks_ssrf_loopback_metadata_ipv6_and_file_schemes(monkeypatch):
    assert len(RESEARCH_CHANNELS) == 15
    bad_urls = [
        "http://169.254.169.254/latest/meta-data",
        "http://127.0.0.1:5432/",
        "http://[::1]:8080/admin",
        "http://10.0.0.5/internal",
        "http://[::ffff:127.0.0.1]/secret",
        "http://localhost:3000/api",
        "file:///etc/passwd",
        "javascript:alert(1)",
    ]
    for bad in bad_urls:
        with pytest.raises(UnsafeTargetUrlError):
            validate_safe_public_url(bad)

    assert validate_safe_public_url("https://example.com/pricing?ref=1") == "https://example.com/pricing?ref=1"

    # DNS rebinding / hostname resolving to private IP must also be rejected
    def fake_private_dns(host, port, *args, **kwargs):
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("10.24.0.8", port or 443))]

    monkeypatch.setattr(socket, "getaddrinfo", fake_private_dns)
    with pytest.raises(UnsafeTargetUrlError):
        validate_safe_public_url("https://rebind.attacker.example/hook")


def test_requires_internal_token_and_isolates_workspace_artifacts(tmp_path):
    settings = IntelMediaSettings(
        internal_token="sec-test-token",
        sandbox_mode=True,
        artifact_dir=str(tmp_path),
    )
    client = TestClient(create_app(settings))
    assert client.get("/healthz").status_code == 200

    # Protected internal route rejects missing/wrong token
    res = client.post("/internal/research/harvest", json={"workspace_id": "ws-1", "channel": "web", "query": "ai"})
    assert res.status_code == 401

    res_wrong = client.post(
        "/internal/research/harvest",
        headers={"x-internal-token": "wrong-token"},
        json={"workspace_id": "ws-1", "channel": "web", "query": "ai"},
    )
    assert res_wrong.status_code == 401

    store = ArtifactStore(base_dir=tmp_path)
    uri = store.put_bytes("ws-alpha", "brand/logo.png", b"PNGDATA", "image/png")
    assert uri == "s3://botworld-artifacts/ws-alpha/brand/logo.png"
    assert store.get_bytes(uri) == b"PNGDATA"
    with pytest.raises(ValueError):
        store.put_bytes("ws-alpha", "../../etc/passwd", b"x", "text/plain")
    with pytest.raises(ValueError):
        store.put_bytes("../ws-escape", "brand/logo.png", b"x", "image/png")
