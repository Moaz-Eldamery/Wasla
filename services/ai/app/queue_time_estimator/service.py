"""Serve the newest switched-on wait-time model (KAN-47). No model, no estimate: the core
then keeps its simple estimate."""

import os
import time
from collections.abc import Callable

import psycopg

from app.queue_time_estimator.features import QueueSnapshot
from app.queue_time_estimator.schemas import WaitEstimate, WaitEstimateRequest
from app.queue_time_estimator.store import StoredModel, load_enabled

CACHE_SECONDS = 300


class WaitEstimator:
    def __init__(
        self,
        loader: Callable[[], StoredModel | None],
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.loader = loader
        self.clock = clock
        self._cached: StoredModel | None = None
        self._loaded_at: float | None = None

    def estimate(self, request: WaitEstimateRequest) -> WaitEstimate:
        stored = self._model()
        if stored is None:
            return WaitEstimate(status="NO_MODEL")
        minutes = stored.model.predict(
            QueueSnapshot(
                people_ahead=request.peopleAhead,
                doctor_average_visit_minutes=request.doctorAverageVisitMinutes,
                doctor_in_consultation=request.doctorInConsultation,
                minutes_into_current_visit=request.minutesIntoCurrentVisit,
                cairo_hour=request.cairoHour,
            )
        )
        return WaitEstimate(
            status="ESTIMATED", estimatedWaitMinutes=minutes, modelVersion=stored.version
        )

    def _model(self) -> StoredModel | None:
        now = self.clock()
        if self._loaded_at is None or now - self._loaded_at >= CACHE_SECONDS:
            self._cached = self.loader()
            self._loaded_at = now
        return self._cached


def configured_wait_estimator() -> WaitEstimator:
    def load() -> StoredModel | None:
        with psycopg.connect(os.environ["DATABASE_URL"], connect_timeout=2) as connection:
            return load_enabled(connection)

    return WaitEstimator(load)
