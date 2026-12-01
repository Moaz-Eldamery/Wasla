"""Internal routes for the admin-editable knowledge base (core → AI only).

The core checks who may call what (admins edit, doctors review) and audits every action;
it passes the staff member's ID along. Results come back as `status` OK / NOT_FOUND /
INVALID so the core can answer 404 or 409; only real failures are a 503.
"""

import os
from collections.abc import Iterator
from datetime import datetime
from functools import lru_cache
from typing import Annotated, Literal

import psycopg
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from app.admin_chatbot.knowledge_base_admin import (
    CATEGORIES,
    Entry,
    EntryText,
    InvalidState,
    KnowledgeBaseEditor,
    NotFound,
    PostgresRepository,
    Version,
)
from app.admin_chatbot.knowledge_base_store import EmbeddingProvider
from app.admin_chatbot.schemas import LocalizedText

router = APIRouter(prefix="/internal/knowledge-base", tags=["knowledge-base"])
Category = Literal[CATEGORIES]  # type: ignore[valid-type]


class EntryInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    category: Category
    title: LocalizedText
    content: LocalizedText
    actorId: str = Field(min_length=1, max_length=64)


class EntryUpdate(EntryInput):
    entryId: str = Field(min_length=1, max_length=64)


class EntryRef(BaseModel):
    model_config = ConfigDict(extra="forbid")

    entryId: str = Field(min_length=1, max_length=64)


class ActiveInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    entryId: str = Field(min_length=1, max_length=64)
    active: bool
    actorId: str = Field(min_length=1, max_length=64)


class ReviewInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    versionId: str = Field(min_length=1, max_length=64)
    decision: Literal["APPROVED", "REJECTED"]
    comment: str | None = Field(default=None, max_length=500)
    actorId: str = Field(min_length=1, max_length=64)


@lru_cache(maxsize=1)
def get_embeddings() -> EmbeddingProvider:
    from app.admin_chatbot.embeddings import configured_embedding_provider

    return configured_embedding_provider()


def get_repository() -> Iterator[PostgresRepository]:
    with psycopg.connect(os.environ["DATABASE_URL"], connect_timeout=5) as connection:
        yield PostgresRepository(connection)


Repo = Annotated[PostgresRepository, Depends(get_repository)]
Embeddings = Annotated[EmbeddingProvider, Depends(get_embeddings)]


def _text(value: EntryText) -> dict:
    return {
        "category": value.category,
        "title": {"en": value.title_en, "ar": value.title_ar},
        "content": {"en": value.content_en, "ar": value.content_ar},
    }


def _iso(value: datetime | None) -> str | None:
    return value.isoformat() if value else None


def _version(v: Version) -> dict:
    return {
        "id": v.id,
        "version": v.version,
        **_text(v.text),
        "status": v.status,
        "changedBy": v.changed_by,
        "changedAt": _iso(v.changed_at),
        "reviewedBy": v.reviewed_by,
        "reviewedAt": _iso(v.reviewed_at),
        "reviewComment": v.review_comment,
    }


def _entry(e: Entry, versions: list[Version], full: bool = False) -> dict:
    pending = next((v for v in versions if v.status == "PENDING_REVIEW"), None)
    view = {
        "id": e.id,
        "sourceId": e.source_id,
        **_text(e.text),
        "active": e.active,
        "publishedVersion": e.published_version,
        "updatedAt": _iso(e.updated_at),
        "pending": _version(pending) if pending else None,
    }
    if full:
        view["versions"] = [_version(v) for v in versions]
    return view


def _safely(action):
    try:
        return action()
    except NotFound:
        return {"status": "NOT_FOUND"}
    except InvalidState as error:
        return {"status": "INVALID", "message": str(error)}
    except Exception:
        # Never log entry text or provider errors.
        raise HTTPException(status_code=503, detail="Knowledge base unavailable.") from None


def _detail(repo: PostgresRepository, entry_id: str) -> dict:
    entry = repo.entry(entry_id)
    if entry is None:
        raise NotFound(entry_id)
    return {"status": "OK", "entry": _entry(entry, repo.versions([entry_id]), full=True)}


@router.post("/entries/list")
def list_entries(repo: Repo) -> dict:
    def run() -> dict:
        entries = repo.entries()
        versions = repo.versions([e.id for e in entries]) if entries else []
        by_entry: dict[str, list[Version]] = {}
        for v in versions:
            by_entry.setdefault(v.entry_id, []).append(v)
        return {"entries": [_entry(e, by_entry.get(e.id, [])) for e in entries]}

    return _safely(run)


@router.post("/entries/get")
def get_entry(body: EntryRef, repo: Repo) -> dict:
    return _safely(lambda: _detail(repo, body.entryId))


@router.post("/entries")
def create_entry(body: EntryInput, repo: Repo, embeddings: Embeddings) -> dict:
    def run() -> dict:
        entry_id = KnowledgeBaseEditor(repo, embeddings).create(_input(body), body.actorId)
        return _detail(repo, entry_id)

    return _safely(run)


@router.post("/entries/update")
def update_entry(body: EntryUpdate, repo: Repo, embeddings: Embeddings) -> dict:
    def run() -> dict:
        KnowledgeBaseEditor(repo, embeddings).update(body.entryId, _input(body), body.actorId)
        return _detail(repo, body.entryId)

    return _safely(run)


@router.post("/entries/active")
def set_active(body: ActiveInput, repo: Repo, embeddings: Embeddings) -> dict:
    def run() -> dict:
        KnowledgeBaseEditor(repo, embeddings).set_active(body.entryId, body.active)
        return _detail(repo, body.entryId)

    return _safely(run)


@router.post("/reviews/list")
def list_reviews(repo: Repo) -> dict:
    def run() -> dict:
        reviews = []
        for v in repo.versions():
            if v.status != "PENDING_REVIEW":
                continue
            entry = repo.entry(v.entry_id)
            current = _text(entry.text) if entry and entry.published_version else None
            reviews.append(
                {
                    "versionId": v.id,
                    "entryId": v.entry_id,
                    "sourceId": entry.source_id if entry else None,
                    "version": v.version,
                    "proposed": _text(v.text),
                    "current": current,
                    "changedBy": v.changed_by,
                    "changedAt": _iso(v.changed_at),
                }
            )
        return {"reviews": reviews}

    return _safely(run)


@router.post("/reviews/decide")
def review(body: ReviewInput, repo: Repo, embeddings: Embeddings) -> dict:
    def run() -> dict:
        KnowledgeBaseEditor(repo, embeddings).review(
            body.versionId, body.decision, body.actorId, body.comment
        )
        return {"status": "OK"}

    return _safely(run)


def _input(body: EntryInput) -> EntryText:
    return EntryText(
        body.category,
        body.title.en.strip(),
        body.title.ar.strip(),
        body.content.en.strip(),
        body.content.ar.strip(),
    )
