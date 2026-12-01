"""Train, test and (if it passes) switch on the wait-time model (KAN-47, KAN-48).

Run from the AI container after the AI migrations:
    python -m app.queue_time_estimator.train
Prints the evaluation. The model is saved either way, switched on only if it passes.
"""

import logging
import os

import psycopg

from app.queue_time_estimator.history import simulate
from app.queue_time_estimator.model import evaluate, fit, split
from app.queue_time_estimator.store import save

logger = logging.getLogger(__name__)


def main() -> None:
    training, test = split(simulate())
    model = fit(training)
    evaluation = evaluate(model, training, test)
    with psycopg.connect(os.environ["DATABASE_URL"]) as connection:
        version = save(connection, model, evaluation, data_source="synthetic_demo")
    logger.info("Wait-time model version %d. %s", version, evaluation.report())


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    main()
