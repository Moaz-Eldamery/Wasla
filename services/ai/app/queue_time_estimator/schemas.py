"""Request and response for the learned wait estimate (KAN-47). Queue facts only."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class WaitEstimateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    peopleAhead: int = Field(ge=0, le=500)
    doctorAverageVisitMinutes: float = Field(gt=0, le=600)
    doctorInConsultation: bool
    minutesIntoCurrentVisit: float = Field(ge=0, le=1440)
    cairoHour: int = Field(ge=0, le=23)


class WaitEstimate(BaseModel):
    status: Literal["ESTIMATED", "NO_MODEL"]
    estimatedWaitMinutes: int | None = None
    modelVersion: int | None = None
