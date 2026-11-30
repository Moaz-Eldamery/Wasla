"""Internal FastAPI route for the symptom checker (core → AI only)."""

from functools import lru_cache
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException

from app.patient_assistant.schemas import SymptomCheckRequest, SymptomCheckResult
from app.patient_assistant.service import SymptomCheckerService, configured_symptom_checker

router = APIRouter(prefix="/internal/patient/symptom-check", tags=["symptom-checker"])


@lru_cache(maxsize=1)
def get_symptom_checker() -> SymptomCheckerService:
    return configured_symptom_checker()


@router.post("", response_model=SymptomCheckResult, response_model_exclude_none=True)
def check_symptoms(
    request: SymptomCheckRequest,
    service: Annotated[SymptomCheckerService, Depends(get_symptom_checker)],
) -> SymptomCheckResult:
    try:
        return service.check(request)
    except Exception:
        # Never log the symptoms, retrieved content, provider response or SDK error.
        raise HTTPException(
            status_code=503, detail="The symptom checker is temporarily unavailable."
        ) from None
