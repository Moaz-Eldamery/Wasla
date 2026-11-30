"""Validated request and response models for the admin chatbot."""

from datetime import date
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

ChatLanguage = Literal["ar", "en"]
AnswerStatus = Literal["ANSWERED", "NO_INFORMATION", "REFUSED"]
RefusalReason = Literal["MEDICAL", "PATIENT_DATA"]


class LocalizedText(BaseModel):
    ar: str
    en: str


class Department(BaseModel):
    """A clinical department the statistics can be filtered by (sent by the core)."""

    id: str = Field(min_length=1, max_length=64)
    name: LocalizedText


class AskQuestion(BaseModel):
    model_config = ConfigDict(extra="forbid")

    question: str = Field(min_length=1, max_length=1000)
    # Sent by the core so statistics questions can be mapped to a query (KAN-52).
    today: date | None = None
    departments: list[Department] = Field(default_factory=list, max_length=100)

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

    status: AnswerStatus
    answer: str = Field(max_length=4000)
    source_ids: list[str] = Field(max_length=5)
    refusal_reason: RefusalReason | None = None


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
