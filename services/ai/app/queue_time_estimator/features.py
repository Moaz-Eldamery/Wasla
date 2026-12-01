"""What the wait-time model sees (KAN-47). Queue facts only: nothing about any patient.

`simple` is today's estimate (people ahead × the doctor's average visit length, KAN-26);
the model learns how far the real wait drifts from it.
"""

from dataclasses import dataclass

FEATURE_NAMES = (
    "simple_estimate",
    "remaining_current_visit",
    "simple_estimate_afternoon",
    "people_ahead",
    "in_consultation",
    "bias",
)


@dataclass(frozen=True)
class QueueSnapshot:
    people_ahead: int
    doctor_average_visit_minutes: float
    doctor_in_consultation: bool
    minutes_into_current_visit: float
    cairo_hour: int

    @property
    def simple_estimate(self) -> float:
        return self.people_ahead * self.doctor_average_visit_minutes


def feature_vector(snapshot: QueueSnapshot) -> list[float]:
    remaining = (
        max(snapshot.doctor_average_visit_minutes - snapshot.minutes_into_current_visit, 1.0)
        if snapshot.doctor_in_consultation
        else 0.0
    )
    afternoon = 1.0 if snapshot.cairo_hour >= 13 else 0.0
    return [
        snapshot.simple_estimate,
        remaining,
        snapshot.simple_estimate * afternoon,
        float(snapshot.people_ahead),
        1.0 if snapshot.doctor_in_consultation else 0.0,
        1.0,
    ]
