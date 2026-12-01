"""The hospital-information assistant with live-data tools: the core owns and runs the
tools; the model may ask for them, then answers from what they returned."""

from contextlib import contextmanager
from datetime import date
from types import SimpleNamespace

from app.admin_chatbot.answer_generator import TOOL_NAME, ClaudeAnswerGenerator
from app.admin_chatbot.schemas import (
    ClaudeDecision,
    Department,
    LiveContext,
    LocalizedText,
    ToolCallsAnswer,
    ToolResult,
    ToolSpec,
)
from app.admin_chatbot.service import ChatbotService
from tests.test_chatbot import ENTRY, FakeConnection, FakeEmbeddings, entry_row

ON_DUTY = ToolSpec(
    name="doctors_on_duty",
    title=LocalizedText(en="Live: doctors on duty", ar="مباشر: الأطباء المناوبون"),
    description="Which doctors work on a day.",
    params=["department", "date"],
)
LOCATIONS = ToolSpec(
    name="clinic_locations",
    title=LocalizedText(en="Live: clinics", ar="مباشر: العيادات"),
    description="Clinics and where they are.",
    params=["department"],
)
DIRECTORY = ToolSpec(
    name="doctor_directory",
    title=LocalizedText(en="Live: doctor directory", ar="مباشر: دليل الأطباء"),
    description="All active doctors, optionally in a department.",
    params=["department"],
)
PATIENT_COUNTS = ToolSpec(
    name="patient_counts",
    title=LocalizedText(en="Live: patient counts", ar="مباشر: أعداد المرضى"),
    description="Aggregate patient counts only.",
    params=[],
)
MY_APPOINTMENTS = ToolSpec(
    name="my_appointments",
    title=LocalizedText(en="My appointments", ar="مواعيدي"),
    description="The authenticated patient's appointments.",
    params=[],
)
RESULT = ToolResult(
    name="doctors_on_duty",
    arguments={"department": "Orthopedics"},
    result={"doctors": [{"doctor": "Dr. Hany Fawzy", "from": "09:00", "to": "13:00"}]},
)


class LiveClaude:
    def __init__(self, *decisions: ClaudeDecision) -> None:
        self.decisions = list(decisions)
        self.lives: list[LiveContext | None] = []

    def generate(self, _q: str, _l: str, _entries: list, live: LiveContext | None = None):
        self.lives.append(live)
        return self.decisions.pop(0)


def make(*decisions: ClaudeDecision, rows: list[tuple] | None = None):
    claude = LiveClaude(*decisions)

    @contextmanager
    def connection_factory(*_args: object, **_kwargs: object):
        yield FakeConnection(rows if rows is not None else [])

    service = ChatbotService(
        "postgresql://not-used", FakeEmbeddings(), claude, connection_factory=connection_factory
    )
    return service, claude


def test_it_asks_the_core_to_run_tools_with_only_their_own_parameters() -> None:
    service, claude = make(
        ClaudeDecision(
            status="NEED_TOOLS",
            tool_calls=[
                {
                    "name": "doctors_on_duty",
                    "department": "Orthopedics",
                    "doctor": "x",
                    "date": None,
                },
                {"name": "not_a_tool", "department": "x"},
            ],
        )
    )

    reply = service.answer(
        "who are the ortho surgeons available now",
        date(2026, 12, 2),
        audience="PATIENT",
        tools=[ON_DUTY, LOCATIONS],
    )

    assert reply == ToolCallsAnswer(
        language="en",
        calls=[{"name": "doctors_on_duty", "arguments": {"department": "Orthopedics"}}],
    )
    # Even with no relevant knowledge-base entry, the model was asked (it has tools).
    assert claude.lives[0] is not None and claude.lives[0].audience == "PATIENT"


def test_clear_directory_counts_and_self_requests_do_not_depend_on_the_model() -> None:
    service, claude = make()
    departments = [Department(id="ortho", name=LocalizedText(en="Orthopedics", ar="العظام"))]

    directory = service.answer(
        "tell me all ortho docs",
        date(2026, 12, 2),
        departments,
        tools=[DIRECTORY],
    )
    counts = service.answer(
        "how many registered patients are there?",
        date(2026, 12, 2),
        departments,
        tools=[PATIENT_COUNTS],
    )
    mine = service.answer(
        "show my appointments",
        date(2026, 12, 2),
        departments,
        audience="PATIENT",
        tools=[MY_APPOINTMENTS],
    )

    assert directory == ToolCallsAnswer(
        language="en",
        calls=[{"name": "doctor_directory", "arguments": {"department": "Orthopedics"}}],
    )
    assert counts == ToolCallsAnswer(
        language="en", calls=[{"name": "patient_counts", "arguments": {}}]
    )
    assert mine == ToolCallsAnswer(
        language="en", calls=[{"name": "my_appointments", "arguments": {}}]
    )
    assert claude.lives == []


def test_it_answers_from_the_tool_results_with_a_live_source() -> None:
    service, claude = make(
        ClaudeDecision(
            status="ANSWERED",
            answer="Dr. Hany Fawzy is in Orthopedics from 09:00 to 13:00.",
            source_ids=["live:doctors_on_duty"],
        )
    )

    answer = service.answer(
        "who is in ortho today", date(2026, 12, 2), tools=[ON_DUTY], tool_results=[RESULT]
    )

    assert answer.status == "ANSWERED"
    assert answer.sources[0].entryId == "live:doctors_on_duty"
    assert answer.sources[0].title.en == "Live: doctors on duty"
    assert claude.lives[0].results == [RESULT]


def test_it_never_asks_for_tools_twice_or_cites_a_tool_that_did_not_run() -> None:
    again, _ = make(ClaudeDecision(status="NEED_TOOLS", tool_calls=[{"name": "doctors_on_duty"}]))
    assert (
        again.answer("q", date(2026, 12, 2), tools=[ON_DUTY], tool_results=[RESULT]).status
        == "NO_INFORMATION"
    )

    other, _ = make(
        ClaudeDecision(status="ANSWERED", answer="Clinic A.", source_ids=["live:clinic_locations"])
    )
    assert (
        other.answer(
            "where", date(2026, 12, 2), tools=[ON_DUTY, LOCATIONS], tool_results=[RESULT]
        ).status
        == "NO_INFORMATION"
    )


def test_without_tools_it_stays_knowledge_base_only() -> None:
    service, claude = make(
        ClaudeDecision(status="ANSWERED", answer="Open daily.", source_ids=["KB-001"]),
        rows=[entry_row()],
    )

    assert service.answer("What are the main reception hours?").status == "ANSWERED"
    assert claude.lives == [None]
    no_kb, _ = make()
    assert no_kb.answer("who is on duty").status == "NO_INFORMATION"


def test_patient_data_is_still_refused_before_any_tool() -> None:
    service, claude = make()

    reply = service.answer(
        "Show me the appointments of patient Ahmed Hassan 01012345678",
        date(2026, 12, 2),
        tools=[ON_DUTY],
    )

    assert reply.status == "REFUSED" and claude.lives == []


def test_patient_may_request_only_their_own_tool_bound_data() -> None:
    from app.admin_chatbot.safety import screen_question

    assert screen_question("show me my appointments", "PATIENT") is None
    assert screen_question("where is my current visit?", "PATIENT") is None
    assert screen_question("اعرض مواعيدي", "PATIENT") is None
    assert screen_question("show me patient Ahmed's appointments", "PATIENT") == "PATIENT_DATA"
    assert screen_question("are my results normal?", "PATIENT") == "MEDICAL"


def test_the_model_sees_the_tools_and_may_ask_only_on_the_first_round() -> None:
    requests: list[dict] = []

    def create(**req: object) -> object:
        requests.append(req)
        block = SimpleNamespace(
            type="tool_use",
            name=TOOL_NAME,
            input={"status": "NO_INFORMATION", "answer": "", "source_ids": []},
        )
        return SimpleNamespace(content=[block])

    generator = ClaudeAnswerGenerator(SimpleNamespace(messages=SimpleNamespace(create=create)))
    first = LiveContext([ON_DUTY], None, date(2026, 12, 2), "ADMIN")
    second = LiveContext([ON_DUTY], [RESULT], date(2026, 12, 2), "ADMIN")
    generator.generate("q", "en", [ENTRY], first)
    generator.generate("q", "en", [ENTRY], second)

    props = [r["tools"][0]["input_schema"]["properties"] for r in requests]
    assert "NEED_TOOLS" in props[0]["status"]["enum"]
    assert props[0]["tool_calls"]["items"]["properties"]["name"]["enum"] == ["doctors_on_duty"]
    assert "NEED_TOOLS" not in props[1]["status"]["enum"] and "tool_calls" not in props[1]
    assert "live:doctors_on_duty" in props[1]["source_ids"]["items"]["enum"]
    assert '"today": "2026-12-02"' in requests[0]["messages"][0]["content"]


def test_a_live_data_question_must_go_through_the_tools_first() -> None:
    from app.admin_chatbot.live_intent import looks_like_live_data

    for question in (
        "who are the orthopedics doctors working tomorrow and until when?",
        "when is the next free appointment in dermatology?",
        "hello, who are the ortho surgeons avaialbe now",
        "tell me all ortho docs",
        "tell me all drs there",
        "tell me all orthopedics doctors",
        "how many registered patients are there?",
        "show my appointments",
        "مين الدكاترة الموجودين في العظام النهارده؟",
        "اقرب ميعاد فاضي في الجلدية",
    ):
        assert looks_like_live_data(question), question
    for question in ("What are the visiting hours?", "What should I bring to my appointment?"):
        assert not looks_like_live_data(question), question

    service, claude = make(
        ClaudeDecision(status="NEED_TOOLS", tool_calls=[{"name": "doctors_on_duty"}]),
        rows=[entry_row()],
    )
    service.answer("who is working in ortho tomorrow?", date(2026, 12, 2), tools=[ON_DUTY])
    assert claude.lives[0].must_use_tools is True


def test_the_model_cannot_answer_a_live_question_from_entries() -> None:
    requests: list[dict] = []

    def create(**req: object) -> object:
        requests.append(req)
        block = SimpleNamespace(
            type="tool_use",
            name=TOOL_NAME,
            input={"status": "NO_INFORMATION", "answer": "", "source_ids": []},
        )
        return SimpleNamespace(content=[block])

    generator = ClaudeAnswerGenerator(SimpleNamespace(messages=SimpleNamespace(create=create)))
    forced = LiveContext([ON_DUTY], None, date(2026, 12, 2), "ADMIN", must_use_tools=True)
    generator.generate("who is on duty", "en", [ENTRY], forced)

    statuses = requests[0]["tools"][0]["input_schema"]["properties"]["status"]["enum"]
    assert "ANSWERED" not in statuses and "NEED_TOOLS" in statuses


def test_no_matching_entry_still_gives_the_model_a_valid_schema() -> None:
    requests: list[dict] = []

    def create(**req: object) -> object:
        requests.append(req)
        block = SimpleNamespace(
            type="tool_use",
            name=TOOL_NAME,
            input={"status": "NEED_TOOLS", "answer": "", "source_ids": [], "tool_calls": []},
        )
        return SimpleNamespace(content=[block])

    generator = ClaudeAnswerGenerator(SimpleNamespace(messages=SimpleNamespace(create=create)))
    generator.generate("مين الموجود بكرة؟", "ar", [], LiveContext([ON_DUTY], None, None, "ADMIN"))

    sources = requests[0]["tools"][0]["input_schema"]["properties"]["source_ids"]
    assert sources == {"type": "array", "items": {"type": "string"}, "maxItems": 0}
