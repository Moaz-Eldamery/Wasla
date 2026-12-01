"""Persist validated knowledge-base entries and their bilingual embeddings."""

import hashlib
from dataclasses import dataclass
from math import isfinite
from typing import Protocol
from uuid import uuid4

from app.admin_chatbot.embeddings import EMBEDDING_DIMENSIONS, EMBEDDING_MODEL
from app.admin_chatbot.knowledge_base import KnowledgeBaseEntry, validate_entries


class EmbeddingProvider(Protocol):
    def embed_documents(self, texts: list[str]) -> list[list[float]]: ...


@dataclass(frozen=True)
class SyncResult:
    entry_count: int
    embeddings_created_or_refreshed: int
    embeddings_unchanged: int


def embedding_text(title: str, content: str) -> str:
    return f"{title.strip()}\n\n{content.strip()}"


def content_hash(language: str, text: str, model: str = EMBEDDING_MODEL) -> str:
    value = f"{model}\0{language}\0{text}".encode()
    return hashlib.sha256(value).hexdigest()


def sync_knowledge_base(
    connection: object, entries: list[KnowledgeBaseEntry], provider: EmbeddingProvider
) -> SyncResult:
    """Seed entries the database doesn't have yet, then refresh embeddings that changed.

    The database is the source of truth (admins edit it, see `knowledge_base_admin.py`), so
    an entry that already exists is never overwritten or deactivated by the file. Embeddings
    are computed from each approved entry's live text, so switching embedding model only
    needs this sync. The caller owns the psycopg connection.
    """
    validate_entries(entries)
    with connection.transaction():
        with connection.cursor() as cursor:
            for entry in entries:
                entry_id = str(uuid4())
                cursor.execute(
                    """
                    INSERT INTO "public"."knowledge_base_entries"
                      ("id", "source_id", "slug", "category", "title_en", "title_ar",
                       "content_en", "content_ar", "data_type", "is_active",
                       "published_version", "updated_at")
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, true, 1, CURRENT_TIMESTAMP)
                    ON CONFLICT ("source_id") DO NOTHING
                    RETURNING "id"
                    """,
                    (
                        entry_id,
                        entry.id,
                        entry.slug,
                        entry.category,
                        entry.title_en,
                        entry.title_ar,
                        entry.content_en,
                        entry.content_ar,
                        entry.data_type,
                    ),
                )
                if cursor.fetchone() is not None:
                    cursor.execute(
                        """
                        INSERT INTO "public"."knowledge_base_versions"
                          ("id", "entry_id", "version", "category", "title_en", "title_ar",
                           "content_en", "content_ar", "status")
                        VALUES (%s, %s, 1, %s, %s, %s, %s, %s, 'PUBLISHED')
                        """,
                        (
                            str(uuid4()),
                            entry_id,
                            entry.category,
                            entry.title_en,
                            entry.title_ar,
                            entry.content_en,
                            entry.content_ar,
                        ),
                    )

    live, existing_hashes = _read_live_entries(connection)
    tasks: list[tuple[str, str, str, str]] = []
    unchanged = 0
    for entry_id, title_en, title_ar, content_en, content_ar in live:
        for language, title, content in (
            ("en", title_en, content_en),
            ("ar", title_ar, content_ar),
        ):
            text = embedding_text(title, content)
            digest = content_hash(language, text)
            if existing_hashes.get((entry_id, language)) == (EMBEDDING_MODEL, digest):
                unchanged += 1
            else:
                tasks.append((entry_id, language, text, digest))

    vectors = provider.embed_documents([task[2] for task in tasks]) if tasks else []
    if len(vectors) != len(tasks):
        raise ValueError("Embedding provider returned an unexpected number of vectors")

    with connection.transaction():
        with connection.cursor() as cursor:
            for (entry_id, language, _, digest), vector in zip(tasks, vectors, strict=True):
                cursor.execute(
                    """
                    INSERT INTO "public"."knowledge_base_embeddings"
                      ("entry_id", "language", "model", "content_hash", "embedding", "updated_at")
                    VALUES (%s, %s, %s, %s, %s::vector, CURRENT_TIMESTAMP)
                    ON CONFLICT ("entry_id", "language") DO UPDATE SET
                      "model" = EXCLUDED."model",
                      "content_hash" = EXCLUDED."content_hash",
                      "embedding" = EXCLUDED."embedding",
                      "updated_at" = CURRENT_TIMESTAMP
                    """,
                    (entry_id, language, EMBEDDING_MODEL, digest, _vector_literal(vector)),
                )

    return SyncResult(len(live), len(tasks), unchanged)


def _read_live_entries(
    connection: object,
) -> tuple[list[tuple[str, str, str, str, str]], dict[tuple[str, str], tuple[str, str]]]:
    """Every approved entry's live text, and the hash of each stored embedding."""
    with connection.transaction():
        with connection.cursor() as cursor:
            cursor.execute(
                """
                SELECT "id", "title_en", "title_ar", "content_en", "content_ar"
                FROM "public"."knowledge_base_entries"
                WHERE "published_version" IS NOT NULL
                ORDER BY "source_id"
                """
            )
            live = [(str(row[0]), *row[1:]) for row in cursor.fetchall()]
            cursor.execute(
                """
                SELECT "entry_id", "language", "model", "content_hash"
                FROM "public"."knowledge_base_embeddings"
                """
            )
            hashes = {(str(row[0]), row[1]): (row[2], row[3]) for row in cursor.fetchall()}
    return live, hashes


def _vector_literal(values: list[float]) -> str:
    if len(values) != EMBEDDING_DIMENSIONS:
        raise ValueError(f"Embedding must contain {EMBEDDING_DIMENSIONS} values")
    if not all(isfinite(value) for value in values):
        raise ValueError("Embedding contains a non-finite value")
    return "[" + ",".join(str(float(value)) for value in values) + "]"
