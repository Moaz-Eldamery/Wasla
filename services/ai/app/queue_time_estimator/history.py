"""Synthetic past visits for training and testing the wait-time model (KAN-47).

The prototype has no real hospital history and the AI service can't read the clinical
database, so it simulates one: each clinic day, each doctor sees a line of patients in
check-in order, one at a time. Visits take longer in the afternoon and vary per doctor.
Each check-in becomes one row: the queue facts at that moment and the wait that followed.
The doctor's average is computed the way the core computes it (last 30 days, at least 5
visits, else 15 minutes, rounded up), so the simple estimate here is the real one.
Fixed seed: the same history every run. Rows come out in time order.
"""

import math
import random
from dataclasses import dataclass
from datetime import date, timedelta

from app.queue_time_estimator.features import QueueSnapshot

HISTORY_DAYS = 30
MIN_VISITS = 5
DEFAULT_VISIT_MINUTES = 15


@dataclass(frozen=True)
class PastVisit:
    day: date
    checked_in_minute: float
    snapshot: QueueSnapshot
    actual_wait_minutes: float


def simulate(days: int = 120, doctors: int = 10, seed: int = 47) -> list[PastVisit]:
    rng = random.Random(seed)
    base_minutes = [rng.uniform(8, 22) for _ in range(doctors)]
    completed: list[list[tuple[date, float]]] = [[] for _ in range(doctors)]
    rows: list[PastVisit] = []
    first_day = date(2026, 6, 1)

    for offset in range(days):
        day = first_day + timedelta(days=offset)
        if day.weekday() in (4, 5):  # Friday and Saturday: clinics closed
            continue
        for doctor in range(doctors):
            average = _average(completed[doctor], day)
            arrivals = sorted(9 * 60 + rng.uniform(0, 6 * 60) for _ in range(rng.randint(10, 24)))
            visits: list[tuple[float, float]] = []  # (start, end) of everyone before
            free_at = 9 * 60.0
            for checked_in in arrivals:
                ahead = sum(1 for begun, _ in visits if begun > checked_in)
                current = next((v for v in visits if v[0] <= checked_in < v[1]), None)
                begins = max(checked_in, free_at)
                slower = 1.25 if begins >= 13 * 60 else 1.0
                length = max(3.0, rng.lognormvariate(math.log(base_minutes[doctor] * slower), 0.35))
                rows.append(
                    PastVisit(
                        day=day,
                        checked_in_minute=checked_in,
                        snapshot=QueueSnapshot(
                            people_ahead=ahead,
                            doctor_average_visit_minutes=average,
                            doctor_in_consultation=current is not None,
                            minutes_into_current_visit=checked_in - current[0] if current else 0.0,
                            cairo_hour=int(checked_in // 60),
                        ),
                        actual_wait_minutes=begins - checked_in,
                    )
                )
                visits.append((begins, begins + length))
                free_at = begins + length
                completed[doctor].append((day, length))
    return rows


def _average(history: list[tuple[date, float]], day: date) -> float:
    recent = [
        length for done, length in history if day - timedelta(days=HISTORY_DAYS) <= done < day
    ]
    if len(recent) < MIN_VISITS:
        return float(DEFAULT_VISIT_MINUTES)
    return float(max(1, math.ceil(sum(recent) / len(recent))))
