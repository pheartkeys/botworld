"""Deterministic outbound_gate validator and FastAPI route."""

from intel_media.outbound_gate.validator import (
    canonicalize_domain_ascii,
    canonicalize_email_and_domain,
    count_distinct_links,
    validate_outbound_email,
)

__all__ = [
    "canonicalize_domain_ascii",
    "canonicalize_email_and_domain",
    "count_distinct_links",
    "validate_outbound_email",
]
