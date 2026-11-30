"""Request and response models for result explanations (KAN-51)."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class ExplanationRequest(BaseModel):
    """The PDF and the test's name; nothing about the patient."""

    model_config = ConfigDict(extra="forbid")

    testName: str = Field(min_length=1, max_length=200)
    pdfBase64: str = Field(min_length=1, max_length=15_000_000)


class FlaggedNumber(BaseModel):
    value: str
    language: Literal["ar", "en"]


class ExplanationDraft(BaseModel):
    status: Literal["DRAFTED", "UNREADABLE"]
    textEn: str | None = None
    textAr: str | None = None
    flaggedNumbers: list[FlaggedNumber] = Field(default_factory=list)


class ClaudeExplanation(BaseModel):
    model_config = ConfigDict(extra="forbid")

    text_en: str = Field(min_length=1, max_length=4000)
    text_ar: str = Field(min_length=1, max_length=4000)
