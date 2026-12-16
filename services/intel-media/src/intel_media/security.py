from __future__ import annotations

import hmac
import ipaddress
import re
import socket
from typing import TYPE_CHECKING
import urllib.parse
from fastapi import Header, HTTPException, Request

if TYPE_CHECKING:
    from intel_media.config import IntelMediaSettings


class UnsafeTargetUrlError(ValueError):
    """Raised when an outbound URL fails SSRF / scheme / public-IP validation."""

    code = "UNSAFE_TARGET_URL"


class InvalidAvatarSourceError(ValueError):
    """Raised when an avatar image or scan video is corrupt, >5.5s, or lacks a detected face."""

    code = "INVALID_AVATAR_SOURCE"


class CrossWorkspaceArtifactError(ValueError):
    """Raised when an artifact URI belongs to a different workspace than the request."""

    code = "CROSS_WORKSPACE_ARTIFACT_FORBIDDEN"


class ArtifactNotFoundError(FileNotFoundError):
    """Raised when an artifact URI does not exist in workspace storage."""

    code = "ARTIFACT_NOT_FOUND"


class InvalidMediaSourceError(ValueError):
    """Raised when a video/media source URI or byte stream is corrupt or undecodable."""

    code = "INVALID_MEDIA_SOURCE"


_BLOCKED_HOSTNAMES = frozenset(
    {
        "localhost",
        "localhost.localdomain",
        "ip6-localhost",
        "ip6-loopback",
        "metadata",
        "metadata.google.internal",
        "instance-data",
    }
)
_BLOCKED_SUFFIXES = (".localhost", ".local", ".internal")
_BLOCKED_INFRA_PORTS = frozenset(
    {
        21,
        22,
        23,
        25,
        53,
        110,
        111,
        135,
        139,
        143,
        389,
        445,
        465,
        587,
        993,
        995,
        1433,
        1521,
        2049,
        2375,
        2376,
        2379,
        3306,
        3389,
        4369,
        5432,
        5672,
        5984,
        6379,
        7000,
        7001,
        9042,
        9200,
        9300,
        11211,
        27017,
        27018,
    }
)
_CONTROL_CHARS_RE = re.compile(r"[\x00-\x1f\x7f]")
_UNTRUSTED_CTRL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
_SCRIPT_STYLE_RE = re.compile(r"<(script|style)\b[^>]*>.*?</\1>", re.IGNORECASE | re.DOTALL)
_HTML_TAG_RE = re.compile(r"<[^>]+>")


def _is_disallowed_ip(ip: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    if isinstance(ip, ipaddress.IPv6Address):
        if ip.ipv4_mapped is not None and _is_disallowed_ip(ip.ipv4_mapped):
            return True
        if ip.sixtofour is not None and _is_disallowed_ip(ip.sixtofour):
            return True
    return (
        not ip.is_global
        or ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_multicast
        or ip.is_reserved
        or ip.is_unspecified
    )


def _try_parse_obfuscated_ip(host: str) -> ipaddress.IPv4Address | ipaddress.IPv6Address | None:
    try:
        return ipaddress.ip_address(host)
    except ValueError:
        pass

    # Detect decimal / hex / octal integer IPv4 notations (e.g. 2130706433, 0x7f000001, 0177.0.0.1)
    if re.fullmatch(r"(?:0x[0-9a-f]+|\d+)(?:\.(?:0x[0-9a-f]+|\d+)){0,3}", host):
        try:
            packed = socket.inet_aton(host)
            return ipaddress.IPv4Address(packed)
        except OSError:
            pass
    return None


def validate_safe_public_url(
    url: str,
    *,
    allow_private_in_test: bool = False,
    strict_dns: bool = False,
) -> str:
    """Validate that `url` uses http/https and does not target loopback, link-local, or private IPs."""
    if not isinstance(url, str):
        raise UnsafeTargetUrlError("Target URL must be a string")
    cleaned = url.strip()
    if not cleaned or _CONTROL_CHARS_RE.search(cleaned):
        raise UnsafeTargetUrlError("Target URL is empty or contains control characters")

    parts = urllib.parse.urlsplit(cleaned)
    scheme = parts.scheme.lower()
    if scheme not in {"http", "https"}:
        raise UnsafeTargetUrlError(f"Disallowed URL scheme: {parts.scheme or '<empty>'}")

    if parts.username is not None or parts.password is not None:
        raise UnsafeTargetUrlError("Credentials in target URL are disallowed")

    try:
        port = parts.port
    except ValueError as exc:
        raise UnsafeTargetUrlError("Invalid URL port") from exc

    effective_port = port or (443 if scheme == "https" else 80)
    if effective_port in _BLOCKED_INFRA_PORTS:
        raise UnsafeTargetUrlError(f"Blocked infrastructure port: {effective_port}")

    raw_host = parts.hostname
    if not raw_host:
        raise UnsafeTargetUrlError("Target URL is missing a hostname")
    if "%" in raw_host:
        raise UnsafeTargetUrlError("IPv6 zone identifiers are disallowed")

    host_lower = raw_host.lower().rstrip(".")
    if not host_lower:
        raise UnsafeTargetUrlError("Target URL hostname is empty")

    if allow_private_in_test:
        return cleaned

    if host_lower in _BLOCKED_HOSTNAMES or host_lower.endswith(_BLOCKED_SUFFIXES):
        raise UnsafeTargetUrlError(f"Blocked internal hostname: {host_lower}")

    parsed_ip = _try_parse_obfuscated_ip(host_lower)
    if parsed_ip is not None:
        if _is_disallowed_ip(parsed_ip):
            raise UnsafeTargetUrlError(f"Target IP is non-public: {parsed_ip}")
        return cleaned

    try:
        addr_infos = socket.getaddrinfo(host_lower, effective_port, type=socket.SOCK_STREAM)
    except socket.gaierror as exc:
        if strict_dns:
            raise UnsafeTargetUrlError(f"Unable to resolve target hostname: {host_lower}") from exc
        return cleaned

    if not addr_infos:
        raise UnsafeTargetUrlError(f"Target hostname resolved to zero addresses: {host_lower}")

    for *_rest, sockaddr in addr_infos:
        ip_str = str(sockaddr[0]).split("%", 1)[0]
        resolved_ip = ipaddress.ip_address(ip_str)
        if _is_disallowed_ip(resolved_ip):
            raise UnsafeTargetUrlError(f"Target hostname {host_lower} resolves to non-public IP {resolved_ip}")

    return cleaned


def validate_relay_or_gpu_url(url: str, settings: IntelMediaSettings) -> str:
    """Validate an opt-in @botworld/runner CDP relay or GPU offload URL against SSRF & port abuse."""
    if not isinstance(url, str):
        raise UnsafeTargetUrlError("Relay URL must be a string")
    cleaned = url.strip()
    if not cleaned or _CONTROL_CHARS_RE.search(cleaned):
        raise UnsafeTargetUrlError("Relay URL is empty or contains control characters")

    parts = urllib.parse.urlsplit(cleaned)
    scheme = parts.scheme.lower()
    if scheme not in {"http", "https"}:
        raise UnsafeTargetUrlError(f"Disallowed relay URL scheme: {parts.scheme or '<empty>'}")

    if parts.username is not None or parts.password is not None:
        raise UnsafeTargetUrlError("Embedded credentials in relay URL are disallowed")

    try:
        port = parts.port
    except ValueError as exc:
        raise UnsafeTargetUrlError("Invalid relay URL port") from exc

    raw_host = parts.hostname
    if not raw_host or "%" in raw_host:
        raise UnsafeTargetUrlError("Missing or invalid relay hostname")

    host_lower = raw_host.lower().rstrip(".")
    effective_port = port or (443 if scheme == "https" else 80)
    if effective_port in _BLOCKED_INFRA_PORTS:
        raise UnsafeTargetUrlError(f"Blocked infrastructure port on relay URL: {effective_port}")

    allowed_hosts = {h.lower().rstrip(".") for h in settings.allowed_relay_hosts}
    allowed_ports = set(settings.allowed_relay_ports)

    if scheme == "http":
        loopback_hosts = {"127.0.0.1", "localhost"} & allowed_hosts
        if host_lower not in loopback_hosts or port is None or effective_port not in allowed_ports:
            raise UnsafeTargetUrlError(
                "Plaintext http relay URL is restricted to explicitly whitelisted loopback runner host and port"
            )
        return cleaned

    # scheme == "https"
    if host_lower in allowed_hosts:
        if effective_port not in allowed_ports:
            raise UnsafeTargetUrlError(f"Relay port {effective_port} is not in allowed_relay_ports")
        return cleaned

    return validate_safe_public_url(cleaned, strict_dns=True)


def require_internal_token(
    request: Request,
    x_internal_token: str | None = Header(default=None, alias="x-internal-token"),
) -> None:
    """FastAPI dependency enforcing constant-time `x-internal-token` authentication."""
    settings = request.app.state.settings
    expected = settings.internal_token
    if (
        not expected
        or x_internal_token is None
        or not hmac.compare_digest(
            x_internal_token.encode("utf-8"),
            expected.encode("utf-8"),
        )
    ):
        raise HTTPException(
            status_code=401,
            detail={"code": "UNAUTHORIZED_INTERNAL_TOKEN", "message": "Invalid or missing x-internal-token"},
        )


def sanitize_untrusted_text(raw: str, *, max_len: int = 4000, strip_html: bool = True) -> str:
    """Sanitize untrusted web/social text before returning or feeding downstream."""
    if not raw:
        return ""
    cleaned = _UNTRUSTED_CTRL_RE.sub("", raw)
    if strip_html:
        cleaned = _SCRIPT_STYLE_RE.sub(" ", cleaned)
        cleaned = _HTML_TAG_RE.sub(" ", cleaned)
    cleaned = re.sub(r"[ \t]+", " ", cleaned)
    cleaned = re.sub(r"\n{3,}", "\n\n", cleaned).strip()
    return cleaned[:max_len]
