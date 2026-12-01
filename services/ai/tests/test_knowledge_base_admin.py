"""The admin-editable knowledge base: what goes live at once and what waits for a doctor."""

from contextlib import contextmanager
from dataclasses import replace
from datetime import UTC, datetime

import pytest

from app.admin_chatbot.embeddings import EMBEDDING_DIMENSIONS
from app.admin_chatbot.knowledge_base_admin import (
    Entry,
    EntryText,
    InvalidState,
    KnowledgeBaseEditor,
    NotFound,
    Version,
)

NOW = datetime(2026, 12, 1, tzinfo=UTC)
HOURS = EntryText("opening-hours", "Reception Hours", "مواعيد الاستقبال", "Open 8 to 8.", "مفتوح.")
REFERRAL = EntryText("referrals", "Neurology", "الأعصاب", "Migraine, epilepsy.", "الصداع النصفي.")


class FakeEmbeddings:
    def __init__(self) -> None:
        self.calls: list[list[str]] = []

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        self.calls.append(texts)
        return [[1.0] + [0.0] * (EMBEDDING_DIMENSIONS - 1) for _ in texts]


class FakeRepository:
    def __init__(self) -> None:
        self._entries: dict[str, Entry] = {}
        self._versions: dict[str, Version] = {}
        self.embedded: list[tuple[str, str]] = []

    @contextmanager
    def transaction(self):
        yield

    def entries(self) -> list[Entry]:
        return list(self._entries.values())

    def entry(self, entry_id: str, lock: bool = False) -> Entry | None:
        return self._entries.get(entry_id)

    def versions(self, entry_ids: list[str] | None = None) -> list[Version]:
        found = [v for v in self._versions.values() if entry_ids is None or v.entry_id in entry_ids]
        return sorted(found, key=lambda v: -v.version)

    def version(self, version_id: str, lock: bool = False) -> Version | None:
        return self._versions.get(version_id)

    def next_source_id(self) -> str:
        return f"KB-{len(self._entries) + 45:03d}"

    def insert_entry(self, entry_id: str, source_id: str, slug: str, text: EntryText) -> None:
        self._entries[entry_id] = Entry(entry_id, source_id, text, False, None, NOW)

    def insert_version(self, entry_id, number, text, status, actor) -> str:
        version_id = f"v{len(self._versions) + 1}"
        self._versions[version_id] = Version(
            version_id, entry_id, number, text, status, actor, NOW, None, None, None
        )
        return version_id

    def supersede_pending(self, entry_id: str) -> None:
        for key, v in self._versions.items():
            if v.entry_id == entry_id and v.status == "PENDING_REVIEW":
                self._versions[key] = replace(v, status="SUPERSEDED")

    def set_version_status(self, version_id, status, actor, comment) -> None:
        self._versions[version_id] = replace(
            self._versions[version_id], status=status, reviewed_by=actor, review_comment=comment
        )

    def publish_text(self, entry_id, text, version, activate) -> None:
        e = self._entries[entry_id]
        self._entries[entry_id] = replace(
            e, text=text, published_version=version, active=e.active or activate
        )

    def set_active(self, entry_id: str, active: bool) -> None:
        self._entries[entry_id] = replace(self._entries[entry_id], active=active)

    def save_embedding(self, entry_id, language, digest, vector) -> None:
        self.embedded.append((entry_id, language))


def editor() -> tuple[KnowledgeBaseEditor, FakeRepository, FakeEmbeddings]:
    repo, embeddings = FakeRepository(), FakeEmbeddings()
    return KnowledgeBaseEditor(repo, embeddings), repo, embeddings


def statuses(repo: FakeRepository, entry_id: str) -> list[str]:
    return [v.status for v in repo.versions([entry_id])]


def test_new_hospital_information_is_live_at_once_and_embedded_in_both_languages() -> None:
    edit, repo, embeddings = editor()

    entry_id = edit.create(HOURS, "admin-1")

    entry = repo.entry(entry_id)
    assert entry.active and entry.published_version == 1
    assert statuses(repo, entry_id) == ["PUBLISHED"]
    assert repo.embedded == [(entry_id, "en"), (entry_id, "ar")]
    assert embeddings.calls == [["Reception Hours\n\nOpen 8 to 8.", "مواعيد الاستقبال\n\nمفتوح."]]


def test_a_new_referral_entry_waits_for_a_doctor_and_is_not_used_until_approved() -> None:
    edit, repo, embeddings = editor()

    entry_id = edit.create(REFERRAL, "admin-1")

    assert not repo.entry(entry_id).active
    assert repo.entry(entry_id).published_version is None
    assert statuses(repo, entry_id) == ["PENDING_REVIEW"]
    assert embeddings.calls == []
    with pytest.raises(InvalidState, match="never been approved"):
        edit.set_active(entry_id, True)

    edit.review(repo.versions([entry_id])[0].id, "APPROVED", "doctor-1", None)

    assert repo.entry(entry_id).active and repo.entry(entry_id).published_version == 1
    assert repo.versions([entry_id])[0].reviewed_by == "doctor-1"


def test_editing_a_referral_keeps_the_approved_text_live_until_review() -> None:
    edit, repo, _ = editor()
    entry_id = edit.create(REFERRAL, "admin-1")
    edit.review(repo.versions([entry_id])[0].id, "APPROVED", "doctor-1", None)

    status = edit.update(entry_id, replace(REFERRAL, content_en="Migraine only."), "admin-1")

    assert status == "PENDING_REVIEW"
    assert repo.entry(entry_id).text.content_en == "Migraine, epilepsy."
    pending = repo.versions([entry_id])[0]
    edit.review(pending.id, "REJECTED", "doctor-1", "Epilepsy belongs here too.")
    assert repo.entry(entry_id).text.content_en == "Migraine, epilepsy."
    assert statuses(repo, entry_id) == ["REJECTED", "PUBLISHED"]


def test_moving_an_entry_into_or_out_of_referrals_needs_a_doctor() -> None:
    edit, repo, _ = editor()
    entry_id = edit.create(HOURS, "admin-1")

    assert (
        edit.update(entry_id, replace(HOURS, category="referrals"), "admin-1") == "PENDING_REVIEW"
    )
    assert repo.entry(entry_id).text.category == "opening-hours"


def test_a_newer_change_replaces_one_still_waiting() -> None:
    edit, repo, _ = editor()
    entry_id = edit.create(REFERRAL, "admin-1")

    edit.update(entry_id, replace(REFERRAL, content_en="Second try."), "admin-1")

    assert statuses(repo, entry_id) == ["PENDING_REVIEW", "SUPERSEDED"]
    old = repo.versions([entry_id])[1]
    with pytest.raises(InvalidState, match="waiting for review"):
        edit.review(old.id, "APPROVED", "doctor-1", None)


def test_hospital_information_edits_publish_a_new_version_and_keep_the_old_one() -> None:
    edit, repo, _ = editor()
    entry_id = edit.create(HOURS, "admin-1")

    assert (
        edit.update(entry_id, replace(HOURS, content_en="Open 9 to 5."), "admin-2") == "PUBLISHED"
    )

    assert repo.entry(entry_id).text.content_en == "Open 9 to 5."
    assert [v.version for v in repo.versions([entry_id])] == [2, 1]


def test_deactivating_keeps_the_entry_and_a_deactivated_entry_stays_off_when_edited() -> None:
    edit, repo, _ = editor()
    entry_id = edit.create(HOURS, "admin-1")

    edit.set_active(entry_id, False)
    edit.update(entry_id, replace(HOURS, content_en="Open 9 to 5."), "admin-1")

    assert not repo.entry(entry_id).active
    edit.set_active(entry_id, True)
    assert repo.entry(entry_id).active


def test_bad_input_and_unknown_records_are_refused() -> None:
    edit, _, _ = editor()

    with pytest.raises(InvalidState, match="Unknown category"):
        edit.create(replace(HOURS, category="gossip"), "admin-1")
    with pytest.raises(InvalidState, match="title_ar"):
        edit.create(replace(HOURS, title_ar="  "), "admin-1")
    with pytest.raises(NotFound):
        edit.update("missing", HOURS, "admin-1")
    with pytest.raises(NotFound):
        edit.review("missing", "APPROVED", "doctor-1", None)
