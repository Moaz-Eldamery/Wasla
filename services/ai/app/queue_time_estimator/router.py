"""Internal FastAPI route for the learned wait estimate (core → AI only)."""

from functools import lru_cache
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException

from app.queue_time_estimator.schemas import WaitEstimate, WaitEstimateRequest
from app.queue_time_estimator.service import WaitEstimator, configured_wait_estimator

router = APIRouter(prefix="/internal/queue/wait-estimate", tags=["wait-estimate"])


@lru_cache(maxsize=1)
def get_wait_estimator() -> WaitEstimator:
    return configured_wait_estimator()


@router.post("", response_model=WaitEstimate, response_model_exclude_none=True)
def estimate_wait(
    request: WaitEstimateRequest,
    estimator: Annotated[WaitEstimator, Depends(get_wait_estimator)],
) -> WaitEstimate:
    try:
        return estimator.estimate(request)
    except Exception:
        raise HTTPException(status_code=503, detail="The wait model is unavailable.") from None
