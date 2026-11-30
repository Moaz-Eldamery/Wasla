import json
from pathlib import Path

import pytest

from app.admin_chatbot.knowledge_base import (
    CSV_PATH,
    JSON_PATH,
    load_csv,
    load_json,
    load_knowledge_base,
)


def test_bundled_knowledge_base_exports_match() -> None:
    entries = load_knowledge_base()

    assert len(entries) == 44
    assert entries == load_csv()
    assert entries == load_json()
    assert entries[0].title_ar
    assert entries[0].content_ar


def test_referral_entries_cover_each_clinical_department_and_await_review() -> None:
    referrals = [entry for entry in load_knowledge_base() if entry.category == "referrals"]

    assert {entry.slug for entry in referrals} == {
        "internal-medicine-referrals",
        "pediatrics-referrals",
        "cardiology-referrals",
        "orthopedics-referrals",
        "dermatology-referrals",
        "ent-referrals",
        "emergency-conditions",
        "choosing-a-department",
    }
    assert all(entry.data_type == "synthetic_demo_pending_clinical_review" for entry in referrals)
    emergency = next(entry for entry in referrals if entry.slug == "emergency-conditions")
    assert "123" in emergency.content_en and "123" in emergency.content_ar


def test_json_rejects_incorrect_declared_entry_count(tmp_path: Path) -> None:
    document = json.loads(JSON_PATH.read_text(encoding="utf-8"))
    document["entry_count"] += 1
    path = tmp_path / "knowledge_base.json"
    path.write_text(json.dumps(document), encoding="utf-8")

    with pytest.raises(ValueError, match="entry_count"):
        load_json(path)


def test_loader_rejects_mismatched_exports(tmp_path: Path) -> None:
    document = json.loads(JSON_PATH.read_text(encoding="utf-8"))
    document["entries"][0]["content_en"] = "Different content"
    path = tmp_path / "knowledge_base.json"
    path.write_text(json.dumps(document), encoding="utf-8")

    with pytest.raises(ValueError, match="do not match"):
        load_knowledge_base(CSV_PATH, path)
