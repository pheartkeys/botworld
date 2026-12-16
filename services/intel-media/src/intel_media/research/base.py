from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import Literal

from intel_media.config import IntelMediaSettings
from intel_media.models import ResearchChannelId, ResearchHarvestRequest, ResearchItem


class ChannelError(RuntimeError):
    """Structured error raised by a research channel adapter."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass(slots=True)
class ChannelResult:
    status: Literal["OK", "NEED_LOGIN", "ERROR"]
    items: list[ResearchItem] = field(default_factory=list)
    error_code: str | None = None
    message: str | None = None


class ResearchChannel(ABC):
    """Base contract for each of the 15 BotWorld research channels."""

    channel_id: ResearchChannelId
    requires_cdp_session: bool = False

    @abstractmethod
    async def fetch(
        self,
        req: ResearchHarvestRequest,
        settings: IntelMediaSettings,
    ) -> ChannelResult:
        """Fetch items for `req` without reading host browser cookies."""
