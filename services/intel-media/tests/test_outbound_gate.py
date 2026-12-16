from fastapi.testclient import TestClient

from intel_media.app import create_app
from intel_media.config import IntelMediaSettings
from intel_media.outbound_gate.validator import canonicalize_email_and_domain, validate_outbound_email


def test_outbound_gate_enforces_all_deterministic_blocks_and_passes_clean_email():
    client = TestClient(create_app(IntelMediaSettings(internal_token="tok", sandbox_mode=True)))
    bad = client.post(
        "/internal/outbound/validate",
        headers={"x-internal-token": "tok"},
        json={
            "recipient_email": "lead@ｅｘａｍｐｌｅ.com",
            "subject": "x" * 91,
            "body": ("word " * 221)
            + " {{first_name}} https://a.co [go](https://b.co) I\u200bhope this email finds you well",
            "dnc_domains": ["example.com"],
            "verification_status": "NO_MX",
            "has_unsubscribe_footer": False,
        },
    )
    assert bad.status_code == 200
    assert bad.json()["allowed"] is False
    reasons = set(bad.json()["reasons"])
    assert reasons == {
        "SUBJECT_TOO_LONG",
        "BODY_TOO_LONG",
        "TOO_MANY_LINKS",
        "UNRESOLVED_MERGE_TAG",
        "SPAM_OR_AI_TELL_DETECTED",
        "DNC_MATCH",
        "UNVERIFIED_RECIPIENT",
        "MISSING_UNSUBSCRIBE",
    }

    good = client.post(
        "/internal/outbound/validate",
        headers={"x-internal-token": "tok"},
        json={
            "recipient_email": "ada@acme-saas.io",
            "subject": "Quick question on your 24h onboarding SOP",
            "body": "Saw your team ships client onboarding in two days. Want our benchmark checklist? https://acme.co/sop\nReply STOP to unsubscribe.",
            "dnc_domains": ["example.com"],
            "verification_status": "VALID",
            "has_unsubscribe_footer": True,
        },
    )
    assert good.status_code == 200
    assert good.json()["allowed"] is True
    assert good.json()["reasons"] == []


def test_markdown_link_is_not_double_counted_and_idna_punycode_dnc_matches():
    canon_email, _local, domain_ascii = canonicalize_email_and_domain("Team@BÜCHER.example")
    assert domain_ascii == "xn--bcher-kva.example"
    assert canon_email == "team@xn--bcher-kva.example"

    from intel_media.models import OutboundGateRequest

    res_md = validate_outbound_email(
        OutboundGateRequest(
            recipient_email="founder@acme.io",
            subject="Short subject",
            body="One markdown anchor [https://acme.io/guide](https://acme.io/guide) only.",
            dnc_domains=["xn--bcher-kva.example"],
            verification_status="VALID",
            has_unsubscribe_footer=True,
        )
    )
    assert res_md.allowed is True
    assert res_md.reasons == []

    res_idna_blocked = validate_outbound_email(
        OutboundGateRequest(
            recipient_email="ceo@bücher.example",
            subject="Short subject",
            body="Plain text note.",
            dnc_domains=["xn--bcher-kva.example"],
            verification_status="VALID",
            has_unsubscribe_footer=True,
        )
    )
    assert res_idna_blocked.allowed is False
    assert "DNC_MATCH" in res_idna_blocked.reasons


def test_multi_url_markdown_invisible_cgj_nested_fullwidth_merge_tags_and_uts46_eszett():
    from intel_media.models import OutboundGateRequest
    from intel_media.outbound_gate.validator import count_distinct_links

    assert count_distinct_links("[https://acme.io/a](https://acme.io/a)") == 1
    assert count_distinct_links("[https://a.co](https://b.co)") == 2
    assert count_distinct_links("[https://a.co https://b.co](https://c.co)") == 3

    # UTS-46 parity for German Eszett (ß -> xn--strae-oqa, matching Node url.domainToASCII)
    canon_de, _loc, dom_de = canonicalize_email_and_domain("ops@straße.de")
    assert dom_de == "xn--strae-oqa.de"
    assert canon_de == "ops@xn--strae-oqa.de"

    res = validate_outbound_email(
        OutboundGateRequest(
            recipient_email="ops@xn--strae-oqa.de",
            subject="Hi ｛｛first_name｝｝",
            body="Let's del\u034fve into [https://a.co](https://b.co) for {{ {company} }}.",
            dnc_domains=["straße.de"],
            verification_status="VALID",
            has_unsubscribe_footer=True,
        )
    )
    assert res.allowed is False
    assert set(res.reasons) == {
        "TOO_MANY_LINKS",
        "UNRESOLVED_MERGE_TAG",
        "SPAM_OR_AI_TELL_DETECTED",
        "DNC_MATCH",
    }

