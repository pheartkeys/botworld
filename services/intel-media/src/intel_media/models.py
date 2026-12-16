from __future__ import annotations

from typing import Annotated, Any, Literal
from pydantic import BaseModel, Field

WorkspaceIdStr = Annotated[str, Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")]

RESEARCH_CHANNELS: tuple[str, ...] = (
    "web",
    "github",
    "reddit",
    "twitter",
    "youtube",
    "linkedin",
    "instagram",
    "facebook",
    "bilibili",
    "xiaohongshu",
    "xiaoyuzhou",
    "xueqiu",
    "v2ex",
    "boss",
    "opencli_site",
)

ResearchChannelId = Literal[
    "web",
    "github",
    "reddit",
    "twitter",
    "youtube",
    "linkedin",
    "instagram",
    "facebook",
    "bilibili",
    "xiaohongshu",
    "xiaoyuzhou",
    "xueqiu",
    "v2ex",
    "boss",
    "opencli_site",
]

CREATIVE_FORMATS: tuple[str, ...] = (
    "instagram_feed",
    "instagram_story",
    "linkedin_post",
    "facebook_ad",
    "x_post",
    "web_banner",
    "email_header",
    "youtube_thumbnail",
)

CreativeFormatId = Literal[
    "instagram_feed",
    "instagram_story",
    "linkedin_post",
    "facebook_ad",
    "x_post",
    "web_banner",
    "email_header",
    "youtube_thumbnail",
]

GridPosition = Literal[
    "top_left",
    "top_center",
    "top_right",
    "center_left",
    "middle_left",
    "center",
    "center_right",
    "middle_right",
    "bottom_left",
    "bottom_center",
    "bottom_right",
]


class ResearchHarvestRequest(BaseModel):
    workspace_id: WorkspaceIdStr
    channel: ResearchChannelId
    query: str | None = None
    target_url: str | None = None
    limit: int = Field(default=5, ge=1, le=100)
    cdp_relay_url: str | None = None
    cdp_relay_token: str | None = None


class ResearchItem(BaseModel):
    url: str
    title: str
    summary: str
    author: str | None = None
    published_at: str | None = None
    access_mode: Literal["public", "runner_cdp", "sandbox"]
    metadata: dict[str, Any] = Field(default_factory=dict)


class ResearchHarvestResponse(BaseModel):
    workspace_id: str
    channel: ResearchChannelId
    status: Literal["OK", "NEED_LOGIN", "ERROR"]
    error_code: str | None = None
    message: str | None = None
    items: list[ResearchItem] = Field(default_factory=list)


class BrandDnaExtractRequest(BaseModel):
    workspace_id: WorkspaceIdStr
    url: str = Field(min_length=1)


class BrandDnaProfile(BaseModel):
    url: str
    brand_name: str
    tagline: str = ""
    primary_colors: list[str]
    secondary_colors: list[str] = Field(default_factory=list)
    fonts: list[str]
    tone_of_voice: str = "Direct"
    key_messages: list[str] = Field(default_factory=list)
    logo_url: str | None = None
    screenshot_url: str | None = None


class CreativeRenderRequest(BaseModel):
    workspace_id: WorkspaceIdStr
    mode: Literal["BRAND_CAMPAIGN", "PHOTO_STUDIO", "BRAND_CREATIVE"] = "BRAND_CAMPAIGN"
    format_id: CreativeFormatId
    photo_style_id: str | None = None
    prefer_runner_gpu: bool = False
    runner_gpu_url: str | None = None
    brand_dna: BrandDnaProfile
    headline: str = Field(min_length=1)
    subheadline: str | None = None
    cta: str | None = None
    prompt_override: str | None = None
    grid_position: GridPosition = "bottom_left"


class CreativeRenderResponse(BaseModel):
    image_url: str
    provider_used: str
    width: int
    height: int
    format_id: CreativeFormatId
    photo_style_id: str | None = None
    foreground_hex: str
    background_hex: str
    wcag_contrast_ratio: float


class TranscriptWord(BaseModel):
    word: str
    start: float = Field(ge=0.0)
    end: float = Field(ge=0.0)


class CaptionCue(BaseModel):
    text: str
    start: float
    end: float


class RetentionPoint(BaseModel):
    second: int
    retention_pct: float = Field(ge=0.0, le=100.0)


class VideoClipAndScoreRequest(BaseModel):
    workspace_id: WorkspaceIdStr
    source_video_url: str = Field(min_length=1)
    start_sec: float = Field(default=0.0, ge=0.0)
    end_sec: float | None = None
    caption_style: str = "bold_amber"
    transcript_words: list[TranscriptWord] | None = None


class VideoClipAndScoreResponse(BaseModel):
    clip_video_url: str
    subtitle_ass_url: str | None = None
    width: int
    height: int
    duration_sec: float
    overall_score: float = Field(ge=0.0, le=100.0)
    predicted_retention_curve: list[RetentionPoint]
    captions: list[CaptionCue]
    caption_style_applied: str
    face_tracking_mode: Literal["yunet_onnx", "center_fallback"]


class AvatarDepthMeshRequest(BaseModel):
    workspace_id: WorkspaceIdStr
    source_url: str = Field(min_length=1)
    source_kind: Literal["SELFIE_IMAGE", "SCAN_VIDEO"] = "SELFIE_IMAGE"
    grid_size: int = Field(default=32, ge=16, le=96)
    require_face_detection: bool = True


class AvatarDepthMeshResponse(BaseModel):
    workspace_id: str
    width: int
    height: int
    zero_bones: bool = True
    depth_grid: list[float]
    mesh_json_url: str
    glb_url: str
    albedo_url: str | None = None


OutboundGateRejectionCode = Literal[
    "SUBJECT_TOO_LONG",
    "BODY_TOO_LONG",
    "TOO_MANY_LINKS",
    "UNRESOLVED_MERGE_TAG",
    "SPAM_OR_AI_TELL_DETECTED",
    "DNC_MATCH",
    "UNVERIFIED_RECIPIENT",
    "MISSING_UNSUBSCRIBE",
]


class OutboundGateRequest(BaseModel):
    recipient_email: str
    subject: str
    body: str
    dnc_domains: list[str] = Field(default_factory=list)
    dnc_emails: list[str] = Field(default_factory=list)
    verification_status: str = "VALID"
    has_unsubscribe_footer: bool = True


class OutboundGateResult(BaseModel):
    allowed: bool
    reasons: list[OutboundGateRejectionCode]
    canonical_recipient: str
