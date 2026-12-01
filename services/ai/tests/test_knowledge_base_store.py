from contextlib import contextmanager

from app.admin_chatbot.embeddings import EMBEDDING_DIMENSIONS
from app.admin_chatbot.knowledge_base import KnowledgeBaseEntry
from app.admin_chatbot.knowledge_base_store import sync_knowledge_base


class FakeProvider:
    def __init__(self) -> None:
        self.calls: list[list[str]] = []

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        self.calls.append(texts)
        return [[1.0] + [0.0] * (EMBEDDING_DIMENSIONS - 1) for _ in texts]


class FakeDatabase:
    """Just enough of wasla_ai for the sync: entries by source ID, versions, embeddings."""

    def __init__(self) -> None:
        self.entries: dict[str, dict] = {}
        self.versions: list[tuple] = []
        self.hashes: dict[tuple[str, str], tuple[str, str]] = {}

    @contextmanager
    def transaction(self):
        yield

    def cursor(self) -> "FakeCursor":
        return FakeCursor(self)


class FakeCursor:
    def __init__(self, db: FakeDatabase) -> None:
        self.db = db
        self.result: list = []

    def __enter__(self) -> "FakeCursor":
        return self

    def __exit__(self, *_: object) -> None:
        return None

    def execute(self, query: str, params: tuple | None = None) -> None:
        if 'INSERT INTO "public"."knowledge_base_entries"' in query:
            entry_id, source_id, _slug, _cat, te, ta, ce, ca, _type = params
            if source_id in self.db.entries:
                self.result = []
            else:
                self.db.entries[source_id] = {"id": entry_id, "text": (te, ta, ce, ca)}
                self.result = [(entry_id,)]
        elif 'INSERT INTO "public"."knowledge_base_versions"' in query:
            self.db.versions.append(params)
        elif 'FROM "public"."knowledge_base_entries"' in query:
            self.result = [(e["id"], *e["text"]) for e in self.db.entries.values()]
        elif 'FROM "public"."knowledge_base_embeddings"' in query:
            self.result = [(eid, lang, *value) for (eid, lang), value in self.db.hashes.items()]
        elif 'INSERT INTO "public"."knowledge_base_embeddings"' in query:
            entry_id, language, model, digest, _vector = params
            self.db.hashes[(entry_id, language)] = (model, digest)
        else:
            raise AssertionError(f"Unexpected SQL: {query}")

    def fetchone(self):
        return self.result[0] if self.result else None

    def fetchall(self) -> list:
        return self.result


def entry(content: str = "Open daily.") -> KnowledgeBaseEntry:
    return KnowledgeBaseEntry(
        "KB-001",
        "main-reception-hours",
        "opening-hours",
        "Main Reception Hours",
        "مواعيد الاستقبال",
        content,
        "مفتوح يوميًا.",
        "synthetic_demo",
    )


def test_sync_seeds_once_and_refreshes_two_language_embeddings() -> None:
    db = FakeDatabase()
    provider = FakeProvider()

    first = sync_knowledge_base(db, [entry()], provider)
    second = sync_knowledge_base(db, [entry()], provider)

    assert first.entry_count == 1
    assert first.embeddings_created_or_refreshed == 2
    assert second.embeddings_created_or_refreshed == 0
    assert second.embeddings_unchanged == 2
    assert len(provider.calls) == 1 and len(provider.calls[0]) == 2
    assert len(db.versions) == 1  # version 1 recorded only when seeded


def test_the_file_never_overwrites_an_entry_an_admin_has_edited() -> None:
    db = FakeDatabase()
    sync_knowledge_base(db, [entry()], FakeProvider())
    db.entries["KB-001"]["text"] = ("Main Reception Hours", "مواعيد", "Admin's new hours.", "x")

    sync_knowledge_base(db, [entry("The file's old hours.")], FakeProvider())

    assert db.entries["KB-001"]["text"][2] == "Admin's new hours."
