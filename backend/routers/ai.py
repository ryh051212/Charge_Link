"""AI 助手对话与地图意图控制路由。"""
from typing import Any, Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field, field_validator

from backend.ai import run_ai_chat
from backend.routers.auth import require_auth

router = APIRouter(tags=["ai"])


class AiHistoryItem(BaseModel):
    """历史对话消息条目（仅允许 user/assistant 角色，防止伪造 system 提示词）。"""

    role: Literal["user", "assistant"]
    content: str = Field(..., min_length=1, max_length=2000)

    @field_validator("content")
    @classmethod
    def strip_history_content(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("历史消息内容不能为空白")
        return cleaned


class AiChatRequest(BaseModel):
    """AI 对话请求体。"""

    message: str = Field(..., min_length=1, max_length=1000)
    history: list[AiHistoryItem] = Field(default_factory=list, max_length=12)
    region: str | None = Field(default=None, max_length=64)
    context_tab: Literal["sites", "demand", "monitoring", "inbox"] | None = None

    @field_validator("message")
    @classmethod
    def strip_message(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("提问内容不能为空白")
        return cleaned


@router.post("/api/ai/chat")
def chat_with_ai(
    payload: AiChatRequest,
    _session: dict[str, Any] = Depends(require_auth),
) -> dict:
    """接收用户自然语言指令，返回中文回复及前端待执行的地图动作列表。"""
    history_dicts = [{"role": item.role, "content": item.content} for item in payload.history]
    return run_ai_chat(
        payload.message, history=history_dicts, region=payload.region, context_tab=payload.context_tab,
    )
