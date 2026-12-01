from contextlib import contextmanager
from datetime import date
from types import SimpleNamespace

from app.admin_chatbot.schemas import (
    ClaudeDecision,
    Department,
    LocalizedText,
    StatisticsQuery,
    StatisticsQueryAnswer,
)
from app.admin_chatbot.service import ChatbotService
from app.admin_chatbot.statistics_intent import (
    TOOL_NAME,
    ClaudeStatisticsIntent,
    looks_like_statistics,
)

CARDIOLOGY = Department(id="dep-cardio", name=LocalizedText(en="Cardiology", ar="أمراض القلب"))
TODAY = date(2026, 11, 30)


class FakeMessages:
    def __init__(self, tool_input: dict) -> None:
        self.tool_input = tool_input
        self.request: dict | None = None

    def create(self, **request: object) -> object:
        self.request = request
        block = SimpleNamespace(type="tool_use", name=TOOL_NAME, input=self.tool_input)
        return SimpleNamespace(content=[block])


def choose(tool_input: dict) -> tuple[StatisticsQuery | None, FakeMessages]:
    messages = FakeMessages(tool_input)
    intent = ClaudeStatisticsIntent(SimpleNamespace(messages=messages))
    return intent.choose(
        "No-show rate in Cardiology last week?", "en", TODAY, [CARDIOLOGY]
    ), messages


def test_hint_spots_statistics_questions_in_both_languages() -> None:
    assert looks_like_statistics("What was the no-show rate in Cardiology last week?")
    assert looks_like_statistics("كام عدد الزيارات في العظام الشهر ده؟")
    assert looks_like_statistics("ما متوسط الانتظار أمس؟")
    assert not looks_like_statistics("How many registered patients are there?")
    assert not looks_like_statistics("كام مريض مسجل عندنا؟")
    assert not looks_like_statistics("Where is the pharmacy?")
    assert not looks_like_statistics("متى يفتح الاستقبال؟")


def test_a_valid_choice_becomes_a_query_and_claude_sees_only_allowed_departments() -> None:
    query, messages = choose(
        {
            "metric": "NO_SHOW_RATE",
            "department_id": "dep-cardio",
            "date_from": "2026-11-21",
            "date_to": "2026-11-27",
        }
    )

    assert query == StatisticsQuery(
        metric="NO_SHOW_RATE",
        departmentId="dep-cardio",
        dateFrom="2026-11-21",
        dateTo="2026-11-27",
    )
    schema = messages.request["tools"][0]["input_schema"]["properties"]
    assert schema["department_id"]["enum"] == ["dep-cardio", None]
    assert '"today": "2026-11-30"' in messages.request["messages"][0]["content"]


def test_invalid_choices_are_dropped() -> None:
    base = {"metric": "VISITS", "department_id": None}
    assert choose({"metric": "NONE"})[0] is None
    assert choose({**base, "date_from": "2026-11-27", "date_to": "2026-11-21"})[0] is None
    assert choose({**base, "date_from": "2026-01-01", "date_to": "2026-11-27"})[0] is None
    assert choose({**base, "date_from": "not-a-date", "date_to": "2026-11-27"})[0] is None
    assert (
        choose(
            {**base, "department_id": "other", "date_from": "2026-11-21", "date_to": "2026-11-27"}
        )[0]
        is None
    )


class FakeIntent:
    def __init__(self, query: StatisticsQuery | None) -> None:
        self.query = query
        self.calls: list[tuple] = []

    def choose(self, *args: object) -> StatisticsQuery | None:
        self.calls.append(args)
        return self.query


class FakeEmbeddings:
    def __init__(self) -> None:
        self.questions: list[str] = []

    def embed_query(self, text: str) -> list[float]:
        self.questions.append(text)
        return [1.0] + [0.0] * 1535


class FakeClaude:
    def __init__(self) -> None:
        self.calls = 0

    def generate(self, *_args: object) -> ClaudeDecision:
        self.calls += 1
        return ClaudeDecision(status="NO_INFORMATION", answer="", source_ids=[])


def make_service(intent: FakeIntent) -> tuple[ChatbotService, FakeEmbeddings]:
    @contextmanager
    def no_rows(*_args: object, **_kwargs: object):
        cursor = SimpleNamespace(execute=lambda *_a: None, fetchall=lambda: [])

        @contextmanager
        def cursor_factory():
            yield cursor

        yield SimpleNamespace(cursor=cursor_factory)

    embeddings = FakeEmbeddings()
    service = ChatbotService(
        "postgresql://not-used",
        embeddings,
        FakeClaude(),
        connection_factory=no_rows,
        statistics_intent=intent,
    )
    return service, embeddings


def test_a_statistics_question_returns_the_query_without_retrieval() -> None:
    query = StatisticsQuery(
        metric="VISITS", departmentId=None, dateFrom="2026-11-24", dateTo="2026-11-30"
    )
    intent = FakeIntent(query)
    service, embeddings = make_service(intent)

    answer = service.answer("How many visits this week?", TODAY, [CARDIOLOGY])

    assert answer == StatisticsQueryAnswer(language="en", query=query)
    assert embeddings.questions == []
    assert intent.calls[0][2:] == (TODAY, [CARDIOLOGY])


def test_other_questions_skip_the_statistics_step() -> None:
    intent = FakeIntent(None)
    service, embeddings = make_service(intent)

    service.answer("Where is the pharmacy?", TODAY, [CARDIOLOGY])
    service.answer("How many visits this week?")  # no `today`: the old request shape

    assert intent.calls == []
    assert len(embeddings.questions) == 2


def test_a_patient_question_is_refused_before_the_statistics_step() -> None:
    intent = FakeIntent(None)
    service, _ = make_service(intent)

    answer = service.answer("Which patients were checked in to Cardiology today?", TODAY, [])

    assert answer.status == "REFUSED"
    assert intent.calls == []
