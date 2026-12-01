"""Request and response models for the symptom checker (KAN-49)."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.admin_chatbot.schemas import Department

SymptomOutcome = Literal["SUGGESTED", "UNSURE", "URGENT", "NOT_SYMPTOMS", "ASK"]


class ConversationTurn(BaseModel):
    """An earlier message in this conversation. The app keeps it; nothing is stored."""

    model_config = ConfigDict(extra="forbid")

    role: Literal["patient", "assistant"]
    text: str = Field(min_length=1, max_length=1000)


class SymptomCheckRequest(BaseModel):
    """Only the conversation and the hospital's clinical departments; nothing about the patient."""

    model_config = ConfigDict(extra="forbid")

    # The patient's newest message.
    symptoms: str = Field(min_length=1, max_length=1000)
    # The conversation so far, oldest first.
    history: list[ConversationTurn] = Field(default_factory=list, max_length=12)
    departments: list[Department] = Field(min_length=1, max_length=100)
    # The core sets this once enough questions were asked: no more questions, decide now.
    final: bool = False

    @field_validator("symptoms", mode="before")
    @classmethod
    def trim(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value


class SymptomCheckResult(BaseModel):
    outcome: SymptomOutcome
    departmentId: str | None = None
    # The assistant's own words (a follow-up question, or why this department), in the
    # patient's language. Only after the guardrails passed it; otherwise left out and the
    # core shows fixed text.
    reply: str | None = None
    language: Literal["ar", "en"]


class SymptomDecision(BaseModel):
    model_config = ConfigDict(extra="forbid")

    describes_symptoms: bool | None = None
    outcome: SymptomOutcome
    department_id: str | None = None
    reply: str | None = None
