"""Validated request and response models for the admin chatbot."""

from dataclasses import dataclass
from datetime import date
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

ChatLanguage = Literal["ar", "en"]
AnswerStatus = Literal["ANSWERED", "NO_INFORMATION", "REFUSED"]
RefusalReason = Literal["MEDICAL", "PATIENT_DATA"]
Audience = Literal["ADMIN", "PATIENT"]
ToolParam = Literal["department", "doctor", "date", "date_to", "days", "limit"]


class LocalizedText(BaseModel):
    ar: str
    en: str


class Department(BaseModel):
    """A clinical department the statistics can be filtered by (sent by the core)."""

    id: str = Field(min_length=1, max_length=64)
    name: LocalizedText


class ToolSpec(BaseModel):
    """A live hospital-data tool the core can run (the core owns the list)."""

    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=64, pattern=r"^[a-z_]+$")
    title: LocalizedText
    description: str = Field(max_length=600)
    params: list[ToolParam] = Field(default_factory=list, max_length=6)


class ToolResult(BaseModel):
    """Role-scoped data returned by the core, with no direct patient identifiers."""

    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=64)
    arguments: dict[str, Any] = Field(default_factory=dict)
    result: dict[str, Any]


class AskQuestion(BaseModel):
    model_config = ConfigDict(extra="forbid")

    question: str = Field(min_length=1, max_length=1000)
    # Sent by the core so statistics questions can be mapped to a query (KAN-52).
    today: date | None = None
    departments: list[Department] = Field(default_factory=list, max_length=100)
    # Who is asking: admins on the website, or patients in the app's assistant.
    audience: Audience = "ADMIN"
    # The live-data tools the model may ask the core to run, and, on the second
    # round, what they returned.
    tools: list[ToolSpec] = Field(default_factory=list, max_length=20)
    tool_results: list[ToolResult] | None = Field(default=None, max_length=5)

    @field_validator("question", mode="before")
    @classmethod
    def trim_question(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value


class AnswerSource(BaseModel):
    entryId: str
    title: LocalizedText


class ChatbotAnswer(BaseModel):
    status: AnswerStatus
    answer: str = Field(min_length=1, max_length=4000)
    language: ChatLanguage
    sources: list[AnswerSource]
    refusalReason: RefusalReason | None = None


class ClaudeDecision(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # NEED_TOOLS: answer only after the core runs `tool_calls`.
    status: Literal["ANSWERED", "NO_INFORMATION", "REFUSED", "NEED_TOOLS"]
    answer: str = Field(default="", max_length=4000)
    source_ids: list[str] = Field(default_factory=list, max_length=8)
    refusal_reason: RefusalReason | None = None
    tool_calls: list[dict[str, Any]] = Field(default_factory=list, max_length=3)


class ToolCall(BaseModel):
    name: str
    arguments: dict[str, Any]


class ToolCallsAnswer(BaseModel):
    """Internal only: asks the core to run these tools and send back the results."""

    status: Literal["TOOL_CALLS"] = "TOOL_CALLS"
    language: ChatLanguage
    calls: list[ToolCall] = Field(min_length=1, max_length=3)


@dataclass(frozen=True)
class LiveContext:
    """The live-data side of one question: the tools, and their results on round two."""

    tools: list[ToolSpec]
    results: list[ToolResult] | None
    today: date | None
    audience: Audience
    # The question is about live data: the first round must ask for tools.
    must_use_tools: bool = False


StatisticsMetric = Literal["VISITS", "AVERAGE_WAIT", "NO_SHOW_RATE", "ALL"]


class StatisticsQuery(BaseModel):
    """One of the fixed read-only statistics queries; the core runs it."""

    metric: StatisticsMetric
    departmentId: str | None
    dateFrom: str
    dateTo: str


class StatisticsQueryAnswer(BaseModel):
    """Internal only: tells the core to answer from the statistics, not from the AI."""

    status: Literal["STATISTICS_QUERY"] = "STATISTICS_QUERY"
    language: ChatLanguage
    query: StatisticsQuery
