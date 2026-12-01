"""Request and response models for the symptom checker (KAN-49)."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.admin_chatbot.schemas import Department

SymptomOutcome = Literal["SUGGESTED", "UNSURE", "URGENT", "NOT_SYMPTOMS"]


class SymptomCheckRequest(BaseModel):
    """Only the symptom text and the hospital's clinical departments; nothing about the patient."""

    model_config = ConfigDict(extra="forbid")

    symptoms: str = Field(min_length=1, max_length=1000)
    departments: list[Department] = Field(min_length=1, max_length=100)

    @field_validator("symptoms", mode="before")
    @classmethod
    def trim(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value


class SymptomCheckResult(BaseModel):
    outcome: SymptomOutcome
    departmentId: str | None = None
    language: Literal["ar", "en"]


class SymptomDecision(BaseModel):
    model_config = ConfigDict(extra="forbid")

    describes_symptoms: bool | None = None
    outcome: SymptomOutcome
    department_id: str | None = None
