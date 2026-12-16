"""
15-Channel Research Adapters for BotWorld Intel-Media Foundry.

Permissive Reference Attribution:
Channel taxonomy and cookie-free vs. opt-in session channel boundaries adapted with reference
to Agent-Reach (MIT License, https://github.com/Panniantong/Agent-Reach). No host disk cookies
are ever read; session-gated channels fail closed with `NEED_LOGIN` / `CDP_OPT_IN_REQUIRED`
unless explicitly relayed through `@botworld/runner --enable-local-cdp`.
"""

from __future__ import annotations

from dataclasses import dataclass
import html
import re
from typing import Any, Callable
import urllib.parse
import httpx

from intel_media.config import IntelMediaSettings
from intel_media.models import RESEARCH_CHANNELS, ResearchChannelId, ResearchHarvestRequest, ResearchItem
from intel_media.research.base import ChannelResult, ResearchChannel
from intel_media.research.cdp_relay import RunnerCdpRelayClient
from intel_media.security import (
    UnsafeTargetUrlError,
    sanitize_untrusted_text,
    validate_relay_or_gpu_url,
    validate_safe_public_url,
)

_TITLE_RE = re.compile(r"<title[^>]*>(.*?)</title>", re.IGNORECASE | re.DOTALL)
_META_DESC_RE = re.compile(
    r'<meta[^>]+(?:name=["\']description["\']|property=["\']og:description["\'])[^>]+content=["\']([^"\']+)["\']',
    re.IGNORECASE,
)


@dataclass(frozen=True, slots=True)
class ChannelSpec:
    channel_id: ResearchChannelId
    domain_base: str
    access_tier: str  # "public" | "public_probe_or_cdp" | "cdp_required"
    live_fetcher: Callable[[ResearchHarvestRequest, httpx.AsyncClient], Any] | None = None


def _build_sandbox_items(channel_id: ResearchChannelId, domain_base: str, req: ResearchHarvestRequest) -> list[ResearchItem]:
    topic = sanitize_untrusted_text(req.query or req.target_url or channel_id, max_len=140)
    slug = re.sub(r"[^a-z0-9]+", "-", topic.lower()).strip("-") or "topic"
    items: list[ResearchItem] = []
    count = min(req.limit, 3)
    for idx in range(1, count + 1):
        url = req.target_url if (idx == 1 and req.target_url) else f"https://{domain_base}/botworld-sandbox/{slug}-{idx}"
        items.append(
            ResearchItem(
                url=url,
                title=f"[{channel_id.upper()}] {topic} — Signal #{idx}",
                summary=f"Deterministic sandbox research signal #{idx} from {channel_id} covering {topic}.",
                author=f"{channel_id}_research_bot",
                access_mode="sandbox",
                metadata={"channel": channel_id, "rank": idx},
            )
        )
    return items


async def _relay_items(
    channel_id: ResearchChannelId,
    req: ResearchHarvestRequest,
    settings: IntelMediaSettings,
) -> ChannelResult:
    relay = RunnerCdpRelayClient(settings)
    raw_items = await relay.fetch_via_runner(
        relay_url=req.cdp_relay_url or "",
        relay_token=req.cdp_relay_token or "",
        channel=channel_id,
        action="search" if not req.target_url else "extract_url",
        params={"query": req.query, "target_url": req.target_url, "limit": req.limit},
    )
    items: list[ResearchItem] = []
    for raw in raw_items[: req.limit]:
        url = str(raw.get("url") or req.target_url or f"https://{channel_id}.example/item")
        items.append(
            ResearchItem(
                url=url,
                title=sanitize_untrusted_text(str(raw.get("title") or channel_id), max_len=240),
                summary=sanitize_untrusted_text(str(raw.get("summary") or raw.get("snippet") or ""), max_len=1200),
                author=sanitize_untrusted_text(str(raw["author"]), max_len=120) if raw.get("author") else None,
                published_at=str(raw["published_at"]) if raw.get("published_at") else None,
                access_mode="runner_cdp",
                metadata={"relayed": True},
            )
        )
    return ChannelResult(status="OK", items=items)


async def _fetch_web(req: ResearchHarvestRequest, client: httpx.AsyncClient) -> list[ResearchItem]:
    if req.target_url:
        safe_url = validate_safe_public_url(req.target_url, strict_dns=True)
        resp = await client.get(safe_url, follow_redirects=False)
        raw_html = resp.text
        title_match = _TITLE_RE.search(raw_html)
        desc_match = _META_DESC_RE.search(raw_html)
        title = html.unescape(title_match.group(1)).strip() if title_match else safe_url
        summary = html.unescape(desc_match.group(1)).strip() if desc_match else sanitize_untrusted_text(raw_html, max_len=600)
        return [
            ResearchItem(
                url=safe_url,
                title=sanitize_untrusted_text(title, max_len=240),
                summary=sanitize_untrusted_text(summary, max_len=1200),
                access_mode="public",
            )
        ]

    q = urllib.parse.quote_plus(req.query or "botworld")
    resp = await client.get(f"https://api.duckduckgo.com/?q={q}&format=json&no_html=1")
    data = resp.json() if resp.status_code == 200 else {}
    items: list[ResearchItem] = []
    if data.get("AbstractURL") and data.get("AbstractText"):
        items.append(
            ResearchItem(
                url=str(data["AbstractURL"]),
                title=sanitize_untrusted_text(str(data.get("Heading") or req.query or "Web"), max_len=240),
                summary=sanitize_untrusted_text(str(data["AbstractText"]), max_len=1200),
                access_mode="public",
            )
        )
    for topic in data.get("RelatedTopics", [])[: req.limit]:
        if isinstance(topic, dict) and topic.get("FirstURL") and topic.get("Text"):
            items.append(
                ResearchItem(
                    url=str(topic["FirstURL"]),
                    title=sanitize_untrusted_text(str(topic["Text"])[:100], max_len=240),
                    summary=sanitize_untrusted_text(str(topic["Text"]), max_len=1200),
                    access_mode="public",
                )
            )
        if len(items) >= req.limit:
            break
    return items


async def _fetch_github(req: ResearchHarvestRequest, client: httpx.AsyncClient) -> list[ResearchItem]:
    q = urllib.parse.quote_plus(req.query or "ai agent")
    url = f"https://api.github.com/search/repositories?q={q}&per_page={req.limit}"
    resp = await client.get(url, headers={"accept": "application/vnd.github+json"})
    if resp.status_code >= 400:
        raise httpx.HTTPStatusError(f"GitHub HTTP {resp.status_code}", request=httpx.Request("GET", url), response=resp)
    rows = resp.json().get("items", [])
    return [
        ResearchItem(
            url=str(row["html_url"]),
            title=sanitize_untrusted_text(str(row.get("full_name") or row.get("name") or ""), max_len=240),
            summary=sanitize_untrusted_text(str(row.get("description") or ""), max_len=1200),
            author=str((row.get("owner") or {}).get("login") or "") or None,
            access_mode="public",
            metadata={"stars": row.get("stargazers_count", 0)},
        )
        for row in rows[: req.limit]
        if isinstance(row, dict) and row.get("html_url")
    ]


async def _fetch_reddit(req: ResearchHarvestRequest, client: httpx.AsyncClient) -> list[ResearchItem]:
    q = urllib.parse.quote_plus(req.query or "automation")
    url = f"https://www.reddit.com/search.json?q={q}&limit={req.limit}"
    resp = await client.get(url)
    if resp.status_code >= 400:
        raise httpx.HTTPStatusError(f"Reddit HTTP {resp.status_code}", request=httpx.Request("GET", url), response=resp)
    children = ((resp.json() or {}).get("data") or {}).get("children") or []
    items: list[ResearchItem] = []
    for child in children[: req.limit]:
        post = (child or {}).get("data") or {}
        permalink = post.get("permalink")
        if not permalink:
            continue
        items.append(
            ResearchItem(
                url=f"https://www.reddit.com{permalink}",
                title=sanitize_untrusted_text(str(post.get("title") or ""), max_len=240),
                summary=sanitize_untrusted_text(str(post.get("selftext") or post.get("title") or ""), max_len=1200),
                author=str(post.get("author") or "") or None,
                access_mode="public",
                metadata={"score": post.get("score", 0)},
            )
        )
    return items


async def _fetch_v2ex(req: ResearchHarvestRequest, client: httpx.AsyncClient) -> list[ResearchItem]:
    url = "https://www.v2ex.com/api/topics/hot.json"
    resp = await client.get(url)
    if resp.status_code >= 400:
        raise httpx.HTTPStatusError(f"V2EX HTTP {resp.status_code}", request=httpx.Request("GET", url), response=resp)
    topics = resp.json() if isinstance(resp.json(), list) else []
    needle = (req.query or "").strip().lower()
    filtered = [
        t
        for t in topics
        if isinstance(t, dict)
        and (not needle or needle in str(t.get("title", "")).lower() or needle in str(t.get("content", "")).lower())
    ] or [t for t in topics if isinstance(t, dict)]
    return [
        ResearchItem(
            url=str(t.get("url") or f"https://www.v2ex.com/t/{t.get('id', 0)}"),
            title=sanitize_untrusted_text(str(t.get("title") or "V2EX Topic"), max_len=240),
            summary=sanitize_untrusted_text(str(t.get("content") or t.get("title") or ""), max_len=1200),
            author=str((t.get("member") or {}).get("username") or "") or None,
            access_mode="public",
        )
        for t in filtered[: req.limit]
    ]


async def _fetch_oembed_or_public_html(
    req: ResearchHarvestRequest,
    client: httpx.AsyncClient,
    oembed_prefix: str | None = None,
) -> list[ResearchItem]:
    if not req.target_url:
        return []
    safe_url = validate_safe_public_url(req.target_url, strict_dns=True)
    if oembed_prefix:
        encoded = urllib.parse.quote(safe_url, safe="")
        resp = await client.get(f"{oembed_prefix}{encoded}")
        if resp.status_code == 200:
            payload = resp.json()
            return [
                ResearchItem(
                    url=safe_url,
                    title=sanitize_untrusted_text(str(payload.get("title") or payload.get("author_name") or safe_url), max_len=240),
                    summary=sanitize_untrusted_text(str(payload.get("html") or payload.get("title") or ""), max_len=1200),
                    author=str(payload.get("author_name") or "") or None,
                    access_mode="public",
                )
            ]
    return await _fetch_web(req, client)


class TableDrivenResearchChannel(ResearchChannel):
    """Unified channel implementation covering public HTTP/JSON/oEmbed and opt-in CDP relay."""

    def __init__(self, spec: ChannelSpec) -> None:
        self.spec = spec
        self.channel_id = spec.channel_id
        self.requires_cdp_session = spec.access_tier == "cdp_required"

    async def fetch(
        self,
        req: ResearchHarvestRequest,
        settings: IntelMediaSettings,
    ) -> ChannelResult:
        if req.target_url:
            validate_safe_public_url(req.target_url)

        if (req.cdp_relay_url or "").strip():
            validate_relay_or_gpu_url(req.cdp_relay_url or "", settings)

        has_cdp_relay = bool((req.cdp_relay_url or "").strip() and (req.cdp_relay_token or "").strip())
        if has_cdp_relay:
            try:
                return await _relay_items(self.channel_id, req, settings)
            except UnsafeTargetUrlError:
                raise
            except PermissionError as exc:
                return ChannelResult(
                    status="NEED_LOGIN",
                    error_code="CDP_OPT_IN_REQUIRED",
                    message=str(exc),
                )
            except httpx.HTTPStatusError as exc:
                return ChannelResult(
                    status="ERROR",
                    error_code="CDP_RELAY_HTTP_ERROR",
                    message=f"Runner CDP relay returned HTTP {exc.response.status_code}",
                )
            except httpx.HTTPError as exc:
                return ChannelResult(
                    status="ERROR",
                    error_code="CDP_RELAY_NETWORK_ERROR",
                    message=str(exc),
                )

        if settings.sandbox_mode:
            return ChannelResult(
                status="OK",
                items=_build_sandbox_items(self.channel_id, self.spec.domain_base, req),
            )

        if self.spec.access_tier == "cdp_required":
            return ChannelResult(
                status="NEED_LOGIN",
                error_code="CDP_OPT_IN_REQUIRED",
                message=(
                    f"Channel '{self.channel_id}' requires opt-in @botworld/runner local CDP relay "
                    "(--enable-local-cdp) with a signed relay token."
                ),
            )

        if self.spec.access_tier == "public_probe_or_cdp" and not req.target_url:
            return ChannelResult(
                status="NEED_LOGIN",
                error_code="CDP_OPT_IN_REQUIRED",
                message=(
                    f"Channel '{self.channel_id}' search requires target_url for cookie-free public probe "
                    "or opt-in @botworld/runner CDP relay."
                ),
            )

        headers = {"user-agent": "BotWorld-IntelMedia/0.1 (+https://botworld.local)"}
        try:
            async with httpx.AsyncClient(timeout=settings.request_timeout_sec, headers=headers) as client:
                if self.spec.live_fetcher is not None:
                    items = await self.spec.live_fetcher(req, client)
                else:
                    items = await _fetch_oembed_or_public_html(req, client)
        except httpx.HTTPStatusError as exc:
            if exc.response.status_code in {401, 403, 429, 999}:
                return ChannelResult(
                    status="NEED_LOGIN",
                    error_code="CDP_OPT_IN_REQUIRED",
                    message=f"Channel '{self.channel_id}' returned HTTP {exc.response.status_code}; opt-in CDP relay required.",
                )
            return ChannelResult(status="ERROR", error_code="UPSTREAM_HTTP_ERROR", message=str(exc))
        except httpx.HTTPError as exc:
            return ChannelResult(status="ERROR", error_code="NETWORK_ERROR", message=str(exc))

        if not items and self.spec.access_tier == "public_probe_or_cdp":
            return ChannelResult(
                status="NEED_LOGIN",
                error_code="CDP_OPT_IN_REQUIRED",
                message=f"Channel '{self.channel_id}' returned no public metadata without CDP relay.",
            )
        return ChannelResult(status="OK", items=items)


_CHANNEL_SPECS: tuple[ChannelSpec, ...] = (
    ChannelSpec("web", "web.example", "public", _fetch_web),
    ChannelSpec("github", "github.com", "public", _fetch_github),
    ChannelSpec("reddit", "reddit.com", "public", _fetch_reddit),
    ChannelSpec(
        "twitter",
        "x.com",
        "public_probe_or_cdp",
        lambda req, client: _fetch_oembed_or_public_html(req, client, "https://publish.twitter.com/oembed?url="),
    ),
    ChannelSpec(
        "youtube",
        "youtube.com",
        "public",
        lambda req, client: _fetch_oembed_or_public_html(req, client, "https://www.youtube.com/oembed?format=json&url="),
    ),
    ChannelSpec("linkedin", "linkedin.com", "public_probe_or_cdp"),
    ChannelSpec("instagram", "instagram.com", "public_probe_or_cdp"),
    ChannelSpec("facebook", "facebook.com", "public_probe_or_cdp"),
    ChannelSpec("bilibili", "bilibili.com", "public"),
    ChannelSpec("xiaohongshu", "xiaohongshu.com", "cdp_required"),
    ChannelSpec("xiaoyuzhou", "xiaoyuzhoufm.com", "public"),
    ChannelSpec("xueqiu", "xueqiu.com", "public_probe_or_cdp"),
    ChannelSpec("v2ex", "v2ex.com", "public", _fetch_v2ex),
    ChannelSpec("boss", "zhipin.com", "cdp_required"),
    ChannelSpec("opencli_site", "opencli.site", "cdp_required"),
)

CHANNEL_REGISTRY: dict[str, ResearchChannel] = {
    spec.channel_id: TableDrivenResearchChannel(spec) for spec in _CHANNEL_SPECS
}

assert tuple(CHANNEL_REGISTRY.keys()) == RESEARCH_CHANNELS
