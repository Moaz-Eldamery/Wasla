"""The admin-editable knowledge base: entries, versions and doctor review.

The database is the source of truth; the repo file only seeds entries that don't exist yet
(`knowledge_base_store.sync_knowledge_base`). The rules (business.md, "Admin chatbot"):

- An admin creates or edits an entry; every change is a new version, never an overwrite.
- A change to hospital information is published at once: the entry's live text is replaced
  and re-embedded, so the chatbot uses it immediately.
- A change that is, or was, in the `referrals` category is medical: it waits in
  PENDING_REVIEW until a doctor approves it. Until then the last approved text stays live.
- A newer change replaces an older one still waiting (that one becomes SUPERSEDED).
- Entries are deactivated, never deleted. One never approved can't be activated.

Staff IDs are stored to say who changed or reviewed what; the core audits every action.
"""

import re
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime
from typing import Literal, Protocol
from uuid import uuid4

from app.admin_chatbot.embeddings import EMBEDDING_MODEL
from app.admin_chatbot.knowledge_base_store import (
    EmbeddingProvider,
    _vector_literal,
    content_hash,
    embedding_text,
)

CATEGORIES = (
    "opening-hours",
    "departments",
    "locations",
    "booking-rules",
    "what-to-bring",
    "visiting-hours",
    "referrals",
)
REVIEWED_CATEGORY = "referrals"
VersionStatus = Literal["PUBLISHED", "PENDING_REVIEW", "REJECTED", "SUPERSEDED"]


@dataclass(frozen=True)
class EntryText:
    category: str
    title_en: str
    title_ar: str
    content_en: str
    content_ar: str


@dataclass(frozen=True)
class Version:
    id: str
    entry_id: str
    version: int
    text: EntryText
    status: VersionStatus
    changed_by: str | None
    changed_at: datetime
    reviewed_by: str | None
    reviewed_at: datetime | None
    review_comment: str | None


@dataclass(frozen=True)
class Entry:
    id: str
    source_id: str
    text: EntryText
    active: bool
    published_version: int | None
    updated_at: datetime


class NotFound(LookupError):
    pass


class InvalidState(ValueError):
    pass


class Repository(Protocol):
    def transaction(self) -> object: ...
    def entries(self) -> list[Entry]: ...
    def entry(self, entry_id: str, lock: bool = False) -> Entry | None: ...
    def versions(self, entry_ids: list[str] | None = None) -> list[Version]: ...
    def version(self, version_id: str, lock: bool = False) -> Version | None: ...
    def next_source_id(self) -> str: ...
    def insert_entry(self, entry_id: str, source_id: str, slug: str, text: EntryText) -> None: ...
    def insert_version(
        self, entry_id: str, number: int, text: EntryText, status: VersionStatus, actor: str
    ) -> str: ...
    def supersede_pending(self, entry_id: str) -> None: ...
    def set_version_status(
        self, version_id: str, status: VersionStatus, actor: str, comment: str | None
    ) -> None: ...
    def publish_text(
        self, entry_id: str, text: EntryText, version: int, activate: bool
    ) -> None: ...
    def set_active(self, entry_id: str, active: bool) -> None: ...
    def save_embedding(self, entry_id: str, language: str, digest: str, vector: str) -> None: ...


def needs_review(*categories: str) -> bool:
    return REVIEWED_CATEGORY in categories


class KnowledgeBaseEditor:
    def __init__(self, repository: Repository, embeddings: EmbeddingProvider) -> None:
        self.repository = repository
        self.embeddings = embeddings

    def create(self, text: EntryText, actor: str) -> str:
        _check(text)
        with self.repository.transaction():
            entry_id = str(uuid4())
            source_id = self.repository.next_source_id()
            self.repository.insert_entry(entry_id, source_id, _slug(source_id, text), text)
            status: VersionStatus = "PENDING_REVIEW" if needs_review(text.category) else "PUBLISHED"
            self.repository.insert_version(entry_id, 1, text, status, actor)
            if status == "PUBLISHED":
                self._publish(entry_id, text, 1, activate=True)
        return entry_id

    def update(self, entry_id: str, text: EntryText, actor: str) -> VersionStatus:
        _check(text)
        with self.repository.transaction():
            entry = self.repository.entry(entry_id, lock=True)
            if entry is None:
                raise NotFound(entry_id)
            number = max((v.version for v in self.repository.versions([entry_id])), default=0) + 1
            self.repository.supersede_pending(entry_id)
            status: VersionStatus = (
                "PENDING_REVIEW"
                if needs_review(entry.text.category, text.category)
                else "PUBLISHED"
            )
            self.repository.insert_version(entry_id, number, text, status, actor)
            if status == "PUBLISHED":
                self._publish(entry_id, text, number, activate=entry.published_version is None)
        return status

    def set_active(self, entry_id: str, active: bool) -> None:
        with self.repository.transaction():
            entry = self.repository.entry(entry_id, lock=True)
            if entry is None:
                raise NotFound(entry_id)
            if active and entry.published_version is None:
                raise InvalidState("This entry has never been approved, so it can't be used yet.")
            self.repository.set_active(entry_id, active)

    def review(
        self,
        version_id: str,
        decision: Literal["APPROVED", "REJECTED"],
        actor: str,
        comment: str | None,
    ) -> None:
        with self.repository.transaction():
            version = self.repository.version(version_id, lock=True)
            if version is None:
                raise NotFound(version_id)
            if version.status != "PENDING_REVIEW":
                raise InvalidState("Only a change waiting for review can be approved or rejected.")
            entry = self.repository.entry(version.entry_id, lock=True)
            if entry is None:
                raise NotFound(version.entry_id)
            if decision == "APPROVED":
                self.repository.set_version_status(version_id, "PUBLISHED", actor, comment)
                self._publish(
                    entry.id,
                    version.text,
                    version.version,
                    activate=entry.published_version is None,
                )
            else:
                self.repository.set_version_status(version_id, "REJECTED", actor, comment)

    def _publish(self, entry_id: str, text: EntryText, number: int, activate: bool) -> None:
        """Make this text the live one and re-embed it, inside the caller's transaction."""
        texts = {
            "en": embedding_text(text.title_en, text.content_en),
            "ar": embedding_text(text.title_ar, text.content_ar),
        }
        vectors = self.embeddings.embed_documents(list(texts.values()))
        if len(vectors) != 2:
            raise ValueError("Embedding provider returned an unexpected number of vectors")
        self.repository.publish_text(entry_id, text, number, activate)
        for (language, value), vector in zip(texts.items(), vectors, strict=True):
            self.repository.save_embedding(
                entry_id, language, content_hash(language, value), _vector_literal(vector)
            )


def _check(text: EntryText) -> None:
    if text.category not in CATEGORIES:
        raise InvalidState(f"Unknown category: {text.category}")
    for field in ("title_en", "title_ar", "content_en", "content_ar"):
        value = getattr(text, field)
        if not value.strip():
            raise InvalidState(f"{field} must not be empty")


def _slug(source_id: str, text: EntryText) -> str:
    words = re.sub(r"[^a-z0-9]+", "-", text.title_en.lower()).strip("-")[:100]
    return f"{words or 'entry'}-{source_id.lower()}"


class PostgresRepository:
    """`Repository` over a psycopg connection to wasla_ai (runtime role: no deletes)."""

    def __init__(self, connection: object) -> None:
        self.connection = connection

    @contextmanager
    def transaction(self) -> Iterator[None]:
        with self.connection.transaction():
            yield

    def entries(self) -> list[Entry]:
        return [self._entry(row) for row in self._all(f"{_ENTRY_SELECT} ORDER BY e.source_id")]

    def entry(self, entry_id: str, lock: bool = False) -> Entry | None:
        rows = self._all(
            f"{_ENTRY_SELECT} WHERE e.id = %s{' FOR UPDATE' if lock else ''}", (entry_id,)
        )
        return self._entry(rows[0]) if rows else None

    def versions(self, entry_ids: list[str] | None = None) -> list[Version]:
        if entry_ids is None:
            rows = self._all(f"{_VERSION_SELECT} ORDER BY v.changed_at DESC")
        else:
            rows = self._all(
                f"{_VERSION_SELECT} WHERE v.entry_id = ANY(%s::uuid[]) ORDER BY v.version DESC",
                (entry_ids,),
            )
        return [self._version(row) for row in rows]

    def version(self, version_id: str, lock: bool = False) -> Version | None:
        rows = self._all(
            f"{_VERSION_SELECT} WHERE v.id = %s{' FOR UPDATE' if lock else ''}", (version_id,)
        )
        return self._version(rows[0]) if rows else None

    def next_source_id(self) -> str:
        rows = self._all(
            """SELECT COALESCE(MAX(substring("source_id" FROM '^KB-([0-9]+)$')::int), 0) + 1
               FROM "public"."knowledge_base_entries" """
        )
        return f"KB-{rows[0][0]:03d}"

    def insert_entry(self, entry_id: str, source_id: str, slug: str, text: EntryText) -> None:
        self._run(
            """INSERT INTO "public"."knowledge_base_entries"
                 ("id", "source_id", "slug", "category", "title_en", "title_ar",
                  "content_en", "content_ar", "data_type", "is_active", "published_version",
                  "updated_at")
               VALUES (%s, %s, %s, %s, %s, %s, %s, %s, 'admin_entered', false, NULL,
                  CURRENT_TIMESTAMP)""",
            (entry_id, source_id, slug, *_fields(text)),
        )

    def insert_version(
        self, entry_id: str, number: int, text: EntryText, status: VersionStatus, actor: str
    ) -> str:
        version_id = str(uuid4())
        self._run(
            """INSERT INTO "public"."knowledge_base_versions"
                 ("id", "entry_id", "version", "category", "title_en", "title_ar",
                  "content_en", "content_ar", "status", "changed_by")
               VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)""",
            (version_id, entry_id, number, *_fields(text), status, actor),
        )
        return version_id

    def supersede_pending(self, entry_id: str) -> None:
        self._run(
            """UPDATE "public"."knowledge_base_versions" SET "status" = 'SUPERSEDED'
               WHERE "entry_id" = %s AND "status" = 'PENDING_REVIEW'""",
            (entry_id,),
        )

    def set_version_status(
        self, version_id: str, status: VersionStatus, actor: str, comment: str | None
    ) -> None:
        self._run(
            """UPDATE "public"."knowledge_base_versions"
               SET "status" = %s, "reviewed_by" = %s, "reviewed_at" = CURRENT_TIMESTAMP,
                   "review_comment" = %s
               WHERE "id" = %s""",
            (status, actor, comment, version_id),
        )

    def publish_text(self, entry_id: str, text: EntryText, version: int, activate: bool) -> None:
        self._run(
            """UPDATE "public"."knowledge_base_entries"
               SET "category" = %s, "title_en" = %s, "title_ar" = %s, "content_en" = %s,
                   "content_ar" = %s, "published_version" = %s,
                   "is_active" = "is_active" OR %s, "updated_at" = CURRENT_TIMESTAMP
               WHERE "id" = %s""",
            (*_fields(text), version, activate, entry_id),
        )

    def set_active(self, entry_id: str, active: bool) -> None:
        self._run(
            """UPDATE "public"."knowledge_base_entries"
               SET "is_active" = %s, "updated_at" = CURRENT_TIMESTAMP WHERE "id" = %s""",
            (active, entry_id),
        )

    def save_embedding(self, entry_id: str, language: str, digest: str, vector: str) -> None:
        self._run(
            """INSERT INTO "public"."knowledge_base_embeddings"
                 ("entry_id", "language", "model", "content_hash", "embedding", "updated_at")
               VALUES (%s, %s, %s, %s, %s::vector, CURRENT_TIMESTAMP)
               ON CONFLICT ("entry_id", "language") DO UPDATE SET
                 "model" = EXCLUDED."model", "content_hash" = EXCLUDED."content_hash",
                 "embedding" = EXCLUDED."embedding", "updated_at" = CURRENT_TIMESTAMP""",
            (entry_id, language, EMBEDDING_MODEL, digest, vector),
        )

    def _all(self, query: str, params: tuple = ()) -> list[tuple]:
        with self.connection.cursor() as cursor:
            cursor.execute(query, params)
            return cursor.fetchall()

    def _run(self, query: str, params: tuple) -> None:
        with self.connection.cursor() as cursor:
            cursor.execute(query, params)

    @staticmethod
    def _entry(row: tuple) -> Entry:
        entry_id, source_id, category, te, ta, ce, ca, active, published, updated = row
        return Entry(
            str(entry_id),
            source_id,
            EntryText(category, te, ta, ce, ca),
            active,
            published,
            updated,
        )

    @staticmethod
    def _version(row: tuple) -> Version:
        vid, eid, number, category, te, ta, ce, ca, status, by, at, rby, rat, comment = row
        return Version(
            str(vid),
            str(eid),
            number,
            EntryText(category, te, ta, ce, ca),
            status,
            str(by) if by else None,
            at,
            str(rby) if rby else None,
            rat,
            comment,
        )


_ENTRY_SELECT = """SELECT e.id, e.source_id, e.category, e.title_en, e.title_ar, e.content_en,
  e.content_ar, e.is_active, e.published_version, e.updated_at
  FROM "public"."knowledge_base_entries" AS e"""
_VERSION_SELECT = """SELECT v.id, v.entry_id, v.version, v.category, v.title_en, v.title_ar,
  v.content_en, v.content_ar, v.status, v.changed_by, v.changed_at, v.reviewed_by,
  v.reviewed_at, v.review_comment
  FROM "public"."knowledge_base_versions" AS v"""


def _fields(text: EntryText) -> tuple[str, str, str, str, str]:
    return (text.category, text.title_en, text.title_ar, text.content_en, text.content_ar)
