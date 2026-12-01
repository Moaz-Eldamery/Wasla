"""The learned wait-time model and its release gate (KAN-47, KAN-48).

A least-squares linear model over the queue features, in plain Python (six numbers, so no
numerical library is needed). The gate: test on the most recent visits the model never saw
(at least 500), and switch the model on only if its mean absolute error is at least 10%
lower than the simple estimate's. Otherwise report it and keep the simple estimate.
"""

from dataclasses import dataclass

from app.queue_time_estimator.features import FEATURE_NAMES, QueueSnapshot, feature_vector
from app.queue_time_estimator.history import PastVisit

ALGORITHM = "linear_least_squares_v1"
MIN_TEST_VISITS = 500
TEST_SHARE = 0.2
REQUIRED_IMPROVEMENT = 0.10
RIDGE = 1e-3


@dataclass(frozen=True)
class WaitModel:
    coefficients: list[float]

    def predict(self, snapshot: QueueSnapshot) -> int:
        value = sum(c * x for c, x in zip(self.coefficients, feature_vector(snapshot), strict=True))
        return max(0, round(value))


@dataclass(frozen=True)
class Evaluation:
    training_visits: int
    test_visits: int
    mae_model: float
    mae_simple: float

    @property
    def improvement(self) -> float:
        return 1 - self.mae_model / self.mae_simple if self.mae_simple > 0 else 0.0

    @property
    def passes(self) -> bool:
        return self.test_visits >= MIN_TEST_VISITS and self.improvement >= REQUIRED_IMPROVEMENT

    def report(self) -> str:
        verdict = (
            "ON: the learned model will be used"
            if self.passes
            else "OFF: keeping the simple estimate"
        )
        return (
            f"Trained on {self.training_visits} visits, tested on the latest {self.test_visits}. "
            f"Average error: model {self.mae_model:.2f} min, simple estimate "
            f"{self.mae_simple:.2f} min ({self.improvement:+.1%}; needs at least "
            f"{REQUIRED_IMPROVEMENT:.0%} and {MIN_TEST_VISITS} test visits). {verdict}."
        )


def split(history: list[PastVisit]) -> tuple[list[PastVisit], list[PastVisit]]:
    """Chronological split: the most recent visits (≥ 500, or 20%) are the test set."""
    ordered = sorted(history, key=lambda v: (v.day, v.checked_in_minute))
    test_size = max(MIN_TEST_VISITS, round(len(ordered) * TEST_SHARE))
    if test_size >= len(ordered):
        raise ValueError(f"Need more than {test_size} visits to train and test")
    return ordered[:-test_size], ordered[-test_size:]


def fit(training: list[PastVisit]) -> WaitModel:
    rows = [feature_vector(v.snapshot) for v in training]
    targets = [v.actual_wait_minutes for v in training]
    n = len(FEATURE_NAMES)
    gram = [
        [sum(r[i] * r[j] for r in rows) + (RIDGE if i == j else 0.0) for j in range(n)]
        for i in range(n)
    ]
    moment = [sum(r[i] * y for r, y in zip(rows, targets, strict=True)) for i in range(n)]
    return WaitModel(_solve(gram, moment))


def evaluate(model: WaitModel, training: list[PastVisit], test: list[PastVisit]) -> Evaluation:
    def mae(predict) -> float:
        return sum(abs(predict(v) - v.actual_wait_minutes) for v in test) / len(test)

    return Evaluation(
        training_visits=len(training),
        test_visits=len(test),
        mae_model=mae(lambda v: model.predict(v.snapshot)),
        mae_simple=mae(lambda v: v.snapshot.simple_estimate),
    )


def _solve(matrix: list[list[float]], vector: list[float]) -> list[float]:
    """Gaussian elimination with partial pivoting."""
    n = len(vector)
    a = [row[:] + [vector[i]] for i, row in enumerate(matrix)]
    for col in range(n):
        pivot = max(range(col, n), key=lambda r: abs(a[r][col]))
        if abs(a[pivot][col]) < 1e-12:
            raise ValueError("The training data cannot determine the model")
        a[col], a[pivot] = a[pivot], a[col]
        for r in range(n):
            if r != col:
                factor = a[r][col] / a[col][col]
                a[r] = [x - factor * y for x, y in zip(a[r], a[col], strict=True)]
    return [a[i][n] / a[i][i] for i in range(n)]
