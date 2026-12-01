"""Model versions in wasla_ai (`public.wait_time_models`). Rows are only ever added: each
training run is kept with its evaluation, switched on or not. The newest switched-on
version is the one used."""

import json
from dataclasses import dataclass

from app.queue_time_estimator.features import FEATURE_NAMES
from app.queue_time_estimator.model import ALGORITHM, Evaluation, WaitModel


@dataclass(frozen=True)
class StoredModel:
    version: int
    model: WaitModel


def save(connection: object, model: WaitModel, evaluation: Evaluation, data_source: str) -> int:
    with connection.cursor() as cursor:
        cursor.execute(
            """
            INSERT INTO "public"."wait_time_models"
              ("version", "algorithm", "features", "coefficients", "training_visits",
               "test_visits", "mae_model", "mae_simple", "enabled", "data_source")
            SELECT COALESCE(MAX("version"), 0) + 1, %s, %s::jsonb, %s::jsonb, %s, %s, %s, %s, %s, %s
            FROM "public"."wait_time_models"
            RETURNING "version"
            """,
            (
                ALGORITHM,
                json.dumps(list(FEATURE_NAMES)),
                json.dumps(model.coefficients),
                evaluation.training_visits,
                evaluation.test_visits,
                evaluation.mae_model,
                evaluation.mae_simple,
                evaluation.passes,
                data_source,
            ),
        )
        version = cursor.fetchone()[0]
    connection.commit()
    return version


def load_enabled(connection: object) -> StoredModel | None:
    """The newest switched-on model, if its features match this code's."""
    with connection.cursor() as cursor:
        cursor.execute(
            """
            SELECT "version", "features", "coefficients"
            FROM "public"."wait_time_models"
            WHERE "enabled" = true AND "algorithm" = %s
            ORDER BY "version" DESC
            LIMIT 1
            """,
            (ALGORITHM,),
        )
        row = cursor.fetchone()
    if row is None:
        return None
    version, features, coefficients = row
    if list(features) != list(FEATURE_NAMES) or len(coefficients) != len(FEATURE_NAMES):
        return None
    return StoredModel(version, WaitModel([float(c) for c in coefficients]))
