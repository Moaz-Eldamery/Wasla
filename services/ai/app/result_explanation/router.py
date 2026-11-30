"""Internal FastAPI route for result explanations (core → AI only)."""

from functools import lru_cache
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException

from app.result_explanation.schemas import ExplanationDraft, ExplanationRequest
from app.result_explanation.service import (
    ResultExplanationService,
    configured_explanation_service,
)

router = APIRouter(prefix="/internal/results/explanation", tags=["result-explanation"])


@lru_cache(maxsize=1)
def get_explanation_service() -> ResultExplanationService:
    return configured_explanation_service()


@router.post("", response_model=ExplanationDraft, response_model_exclude_none=True)
def draft_explanation(
    request: ExplanationRequest,
    service: Annotated[ResultExplanationService, Depends(get_explanation_service)],
) -> ExplanationDraft:
    try:
        return service.draft(request)
    except Exception:
        # Never log the report, the draft, the provider response or the SDK error.
        raise HTTPException(
            status_code=503, detail="Result explanations are temporarily unavailable."
        ) from None
