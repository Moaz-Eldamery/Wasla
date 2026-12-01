"""KAN-47 (learned wait estimate) and KAN-48 (its release gate)."""

import json
from datetime import date, timedelta

from fastapi.testclient import TestClient

from app.main import app
from app.queue_time_estimator.features import FEATURE_NAMES, QueueSnapshot
from app.queue_time_estimator.history import PastVisit, simulate
from app.queue_time_estimator.model import (
    MIN_TEST_VISITS,
    Evaluation,
    WaitModel,
    evaluate,
    fit,
    split,
)
from app.queue_time_estimator.router import get_wait_estimator
from app.queue_time_estimator.schemas import WaitEstimateRequest
from app.queue_time_estimator.service import CACHE_SECONDS, WaitEstimator
from app.queue_time_estimator.store import StoredModel, load_enabled, save


def snapshot(
    ahead: int = 2, average: float = 12.0, busy: bool = True, into: float = 4.0
) -> QueueSnapshot:
    return QueueSnapshot(ahead, average, busy, into, 10)


def test_the_test_set_is_the_most_recent_visits_and_at_least_500() -> None:
    history = simulate(days=60, doctors=6)
    training, test = split(history)

    assert len(test) >= MIN_TEST_VISITS
    last_trained = max((v.day, v.checked_in_minute) for v in training)
    assert all((v.day, v.checked_in_minute) > last_trained for v in test)


def test_the_model_beats_the_simple_estimate_by_10_percent_on_unseen_visits() -> None:
    training, test = split(simulate())
    evaluation = evaluate(fit(training), training, test)

    assert evaluation.test_visits >= MIN_TEST_VISITS
    assert evaluation.improvement >= 0.10
    assert evaluation.passes
    assert "ON: the learned model will be used" in evaluation.report()


def test_a_model_that_does_not_beat_the_simple_estimate_stays_off() -> None:
    # Waits that are exactly the simple estimate: nothing to learn, no improvement.
    start = date(2026, 6, 1)
    history = [
        PastVisit(start + timedelta(days=i // 20), float(i % 20), s, s.simple_estimate)
        for i in range(1500)
        for s in [snapshot(ahead=i % 7, average=10 + i % 5, busy=i % 3 == 0, into=i % 9)]
    ]
    training, test = split(history)
    evaluation = evaluate(fit(training), training, test)

    assert not evaluation.passes
    assert "OFF: keeping the simple estimate" in evaluation.report()


def test_too_few_test_visits_never_pass() -> None:
    assert not Evaluation(training_visits=100, test_visits=499, mae_model=1, mae_simple=10).passes


class FakeCursor:
    def __init__(self, row: tuple | None = None) -> None:
        self.row = row
        self.executed: list[tuple] = []

    def __enter__(self) -> "FakeCursor":
        return self

    def __exit__(self, *_: object) -> None:
        return None

    def execute(self, query: str, params: tuple) -> None:
        self.executed.append((query, params))

    def fetchone(self) -> tuple | None:
        return self.row


class FakeConnection:
    def __init__(self, cursor: FakeCursor) -> None:
        self._cursor = cursor
        self.committed = False

    def cursor(self) -> FakeCursor:
        return self._cursor

    def commit(self) -> None:
        self.committed = True


def test_every_run_is_saved_with_its_evaluation_and_on_or_off() -> None:
    cursor = FakeCursor((3,))
    connection = FakeConnection(cursor)
    failing = Evaluation(training_visits=900, test_visits=600, mae_model=9.5, mae_simple=10)

    version = save(connection, WaitModel([1.0] * 6), failing, "synthetic_demo")

    query, params = cursor.executed[0]
    assert version == 3 and connection.committed
    assert "INSERT INTO" in query and "UPDATE" not in query
    assert json.loads(params[1]) == list(FEATURE_NAMES)
    assert params[-2] is False  # enabled
    assert params[-1] == "synthetic_demo"


def test_only_a_model_with_this_codes_features_is_loaded() -> None:
    good = FakeConnection(FakeCursor((2, list(FEATURE_NAMES), [0.5] * 6)))
    stale = FakeConnection(FakeCursor((1, ["people_ahead"], [0.5])))

    assert load_enabled(good) == StoredModel(2, WaitModel([0.5] * 6))
    assert load_enabled(stale) is None
    assert load_enabled(FakeConnection(FakeCursor(None))) is None


REQUEST = WaitEstimateRequest(
    peopleAhead=2,
    doctorAverageVisitMinutes=12,
    doctorInConsultation=True,
    minutesIntoCurrentVisit=4,
    cairoHour=10,
)


def test_no_switched_on_model_means_no_estimate() -> None:
    assert WaitEstimator(lambda: None).estimate(REQUEST).status == "NO_MODEL"


def test_the_estimate_uses_the_model_and_reloads_it_every_five_minutes() -> None:
    loads: list[int] = []
    now = [0.0]

    def loader() -> StoredModel:
        loads.append(1)
        return StoredModel(4, WaitModel([1, 1, 0, 0, 0, 0]))  # simple + remaining

    estimator = WaitEstimator(loader, clock=lambda: now[0])
    result = estimator.estimate(REQUEST)
    estimator.estimate(REQUEST)
    now[0] = CACHE_SECONDS + 1
    estimator.estimate(REQUEST)

    assert result.status == "ESTIMATED"
    assert result.estimatedWaitMinutes == 2 * 12 + (12 - 4)
    assert result.modelVersion == 4
    assert len(loads) == 2


def test_the_route_validates_and_hides_errors() -> None:
    class Broken:
        def estimate(self, _request: WaitEstimateRequest) -> object:
            raise RuntimeError("database detail")

    app.dependency_overrides[get_wait_estimator] = lambda: Broken()
    try:
        client = TestClient(app)
        bad = client.post("/internal/queue/wait-estimate", json={"peopleAhead": -1})
        down = client.post("/internal/queue/wait-estimate", json=REQUEST.model_dump())
        assert bad.status_code == 422
        assert down.status_code == 503 and "database" not in down.text
    finally:
        app.dependency_overrides.clear()
