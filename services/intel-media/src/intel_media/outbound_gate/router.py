from __future__ import annotations

from fastapi import APIRouter

from intel_media.models import OutboundGateRequest, OutboundGateResult
from intel_media.outbound_gate.validator import validate_outbound_email

router = APIRouter()


@router.post(
    "/internal/outbound/validate",
    response_model=OutboundGateResult,
    response_model_exclude_none=True,
)
def validate_outbound_route(req: OutboundGateRequest) -> OutboundGateResult:
    return validate_outbound_email(req)
