from __future__ import annotations

import re
import unicodedata

try:
    import idna as _uts46_idna
except ImportError:  # pragma: no cover
    _uts46_idna = None  # type: ignore[assignment]

from intel_media.models import (
    OutboundGateRejectionCode,
    OutboundGateRequest,
    OutboundGateResult,
)

MAX_SUBJECT_CHARS = 90
MAX_BODY_WORDS = 220
MAX_LINKS = 1

# Includes CGJ (\u034f), ALM (\u061c), MVS (\u180e), ZWSP/ZWNJ/ZWJ/LRM/RLM (\u200b-\u200f),
# bidi controls (\u202a-\u202e, \u2066-\u2069), invisible math/word joiner (\u2060-\u2064),
# deprecated format chars (\u206a-\u206f), variation selectors (\ufe00-\ufe0f), BOM (\ufeff), soft hyphen (\u00ad).
_INVISIBLE_CHARS_RE = re.compile(
    r"[\u00ad\u034f\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufe00-\ufe0f\ufeff]"
)
_MARKDOWN_LINK_RE = re.compile(r"\[([^\]]*)\]\((https?://[^\s)]+)\)", re.IGNORECASE)
_BARE_URL_RE = re.compile(r"https?://[^\s<>\"')\]]+", re.IGNORECASE)
_MERGE_TAG_RE = re.compile(r"\{\{[^\n]{1,200}?\}\}|\{%[^\n]{1,200}?%\}")

_SPAM_AND_AI_TELL_PHRASES: tuple[str, ...] = (
    "i hope this email finds you well",
    "hope this email finds you well",
    "hope this finds you well",
    "delve into",
    "let's delve",
    "in today's fast-paced world",
    "fast-paced world",
    "tapestry of",
    "synergize",
    "synergy",
    "100% free",
    "act now",
    "wire transfer",
    "guaranteed winner",
    "urgent action required",
)


def strip_zero_width(text: str, replacement: str = "") -> str:
    return _INVISIBLE_CHARS_RE.sub(replacement, text or "")


def _encode_uts46_label(label: str) -> str:
    if _uts46_idna is not None:
        try:
            return _uts46_idna.encode(label, uts46=True).decode("ascii").lower()
        except _uts46_idna.IDNAError:
            pass
    if label.startswith("xn--"):
        try:
            decoded = label.encode("ascii").decode("idna")
            return decoded.encode("idna").decode("ascii").lower()
        except UnicodeError:
            return label.lower()
    try:
        return label.encode("idna").decode("ascii").lower()
    except UnicodeError:
        return label.lower()


def canonicalize_domain_ascii(raw_domain: str) -> str:
    norm = unicodedata.normalize("NFKC", strip_zero_width(raw_domain)).strip().lower().strip(".")
    if not norm:
        return ""
    if _uts46_idna is not None:
        try:
            return _uts46_idna.encode(norm, uts46=True).decode("ascii").lower()
        except _uts46_idna.IDNAError:
            pass
    labels = [_encode_uts46_label(lbl) for lbl in norm.split(".") if lbl]
    return ".".join(labels)


def canonicalize_email_and_domain(raw_email: str) -> tuple[str, str, str]:
    cleaned = unicodedata.normalize("NFKC", strip_zero_width(raw_email)).strip().lower()
    if "@" not in cleaned:
        return cleaned, cleaned, ""
    local_part, raw_domain = cleaned.rsplit("@", 1)
    local_clean = local_part.strip()
    domain_ascii = canonicalize_domain_ascii(raw_domain)
    if not local_clean or not domain_ascii:
        return cleaned, local_clean, domain_ascii
    return f"{local_clean}@{domain_ascii}", local_clean, domain_ascii


def _norm_url_token(url: str) -> str:
    return url.strip().rstrip(".,;:!?").lower()


def count_distinct_links(body: str) -> int:
    """Count HTTP(S) links in `body`, deduplicating `[label](target)` only when `label == target`."""
    cleaned = unicodedata.normalize("NFKC", strip_zero_width(body))
    spans: list[tuple[int, int]] = []
    md_url_count = 0

    for match in _MARKDOWN_LINK_RE.finditer(cleaned):
        label = match.group(1).strip()
        target = match.group(2).strip()
        spans.append(match.span())

        if _norm_url_token(label) == _norm_url_token(target):
            md_url_count += 1
        else:
            distinct_in_anchor = {_norm_url_token(target)}
            for label_url in _BARE_URL_RE.findall(label):
                distinct_in_anchor.add(_norm_url_token(label_url))
            md_url_count += len(distinct_in_anchor)

    if spans:
        chars = list(cleaned)
        for start, end in spans:
            for idx in range(start, end):
                chars[idx] = " "
        remainder = "".join(chars)
    else:
        remainder = cleaned

    bare_count = len(_BARE_URL_RE.findall(remainder))
    return md_url_count + bare_count


def _contains_spam_or_ai_tell(subject: str, body: str) -> bool:
    combined_raw = f"{subject}\n{body}"
    for zw_rep in ("", " "):
        norm = unicodedata.normalize("NFKC", strip_zero_width(combined_raw, replacement=zw_rep))
        norm = norm.replace("\u2019", "'").replace("\u2018", "'").lower()
        collapsed = re.sub(r"\s+", " ", norm)
        for phrase in _SPAM_AND_AI_TELL_PHRASES:
            if phrase in collapsed:
                return True
    return False


def _matches_dnc(
    canonical_email: str,
    recipient_domain: str,
    dnc_domains: list[str],
    dnc_emails: list[str],
) -> bool:
    if not recipient_domain and not canonical_email:
        return False

    for entry in [*dnc_domains, *dnc_emails]:
        raw = (entry or "").strip()
        if not raw:
            continue
        if "@" in raw:
            rule_email, _loc, _dom = canonicalize_email_and_domain(raw)
            if rule_email and canonical_email == rule_email:
                return True
        else:
            rule_domain = canonicalize_domain_ascii(raw)
            if rule_domain and (
                recipient_domain == rule_domain or recipient_domain.endswith(f".{rule_domain}")
            ):
                return True
    return False


def validate_outbound_email(req: OutboundGateRequest) -> OutboundGateResult:
    """Enforce all 8 deterministic outbound_gate checks prior to email dispatch."""
    reasons: list[OutboundGateRejectionCode] = []

    canonical_email, local_part, domain_ascii = canonicalize_email_and_domain(req.recipient_email)

    subject_norm = unicodedata.normalize("NFKC", strip_zero_width(req.subject)).strip()
    if len(subject_norm) > MAX_SUBJECT_CHARS:
        reasons.append("SUBJECT_TOO_LONG")

    body_norm = unicodedata.normalize("NFKC", strip_zero_width(req.body))
    word_count = len(body_norm.split())
    if word_count > MAX_BODY_WORDS:
        reasons.append("BODY_TOO_LONG")

    if count_distinct_links(req.body) > MAX_LINKS:
        reasons.append("TOO_MANY_LINKS")

    if _MERGE_TAG_RE.search(subject_norm) or _MERGE_TAG_RE.search(body_norm):
        reasons.append("UNRESOLVED_MERGE_TAG")

    if _contains_spam_or_ai_tell(req.subject, req.body):
        reasons.append("SPAM_OR_AI_TELL_DETECTED")

    if _matches_dnc(canonical_email, domain_ascii, req.dnc_domains, req.dnc_emails):
        reasons.append("DNC_MATCH")

    email_syntactically_valid = bool(local_part and domain_ascii and "." in domain_ascii)
    if not email_syntactically_valid or req.verification_status.strip().upper() != "VALID":
        reasons.append("UNVERIFIED_RECIPIENT")

    if not req.has_unsubscribe_footer:
        reasons.append("MISSING_UNSUBSCRIBE")

    return OutboundGateResult(
        allowed=len(reasons) == 0,
        reasons=reasons,
        canonical_recipient=canonical_email,
    )
