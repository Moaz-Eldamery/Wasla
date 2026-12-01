"""The symptom checker test set (KAN-50).

The 20 urgent cases are checked against the core's fixed urgent list by the core test
`urgent-symptoms.test-set.spec.ts` (20/20, or the feature doesn't ship). Here: the set's
shape, and with WASLA_LIVE_EVAL=1 (CI's `chatbot-eval` job) the 80 routine cases through
the real retrieval and Claude, which must pick an acceptable department for at least 72.
The expected answers are awaiting a doctor's review (`clinical_review` in the file).
"""

import json
import os
from collections import Counter
from pathlib import Path

import pytest

from app.patient_assistant.schemas import SymptomCheckRequest

TEST_SET = json.loads((Path(__file__).parent / "symptom_checker_test_set.json").read_text("utf-8"))
CASES = TEST_SET["cases"]
DEPARTMENT_IDS = {department["id"] for department in TEST_SET["departments"]}


def test_the_set_has_the_agreed_shape() -> None:
    counts = Counter((case["kind"], case["language"]) for case in CASES)

    assert counts == {
        ("routine", "en"): 40,
        ("routine", "ar"): 40,
        ("urgent", "en"): 10,
        ("urgent", "ar"): 10,
    }
    assert len({case["id"] for case in CASES}) == 100
    assert TEST_SET["pass_marks"] == {"routine": 72, "urgent": 20}
    assert TEST_SET["clinical_review"].startswith("pending")


def test_routine_cases_name_known_departments_and_cover_all_of_them() -> None:
    routine = [case for case in CASES if case["kind"] == "routine"]

    assert all(
        case["departments"] and set(case["departments"]) <= DEPARTMENT_IDS for case in routine
    )
    assert {case["departments"][0] for case in routine} == DEPARTMENT_IDS


@pytest.mark.skipif(os.getenv("WASLA_LIVE_EVAL") != "1", reason="live run: set WASLA_LIVE_EVAL=1")
def test_live_symptom_checker_meets_the_pass_mark() -> None:
    from app.patient_assistant.service import configured_symptom_checker

    service = configured_symptom_checker()
    misses = []
    for case in CASES:
        if case["kind"] != "routine":
            continue
        # final=True: the gate measures the department choice for one description, so the
        # assistant may not answer with a follow-up question here.
        result = service.check(
            SymptomCheckRequest(
                symptoms=case["symptoms"], departments=TEST_SET["departments"], final=True
            )
        )
        if result.outcome != "SUGGESTED" or result.departmentId not in case["departments"]:
            misses.append(case["id"])

    correct = 80 - len(misses)
    print(f"symptom checker test set: {correct}/80 routine correct; missed: {misses}")
    assert correct >= TEST_SET["pass_marks"]["routine"], misses
