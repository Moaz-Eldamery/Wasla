"""Grounded orchestration for the admin chatbot."""

import os
import unicodedata
from collections.abc import Callable
from datetime import date
from typing import Protocol

import psycopg

from app.admin_chatbot.embeddings import DEFAULT_MINIMUM_RELEVANCE
from app.admin_chatbot.live_intent import direct_tool_call, looks_like_live_data
from app.admin_chatbot.retrieval import (
    KnowledgeBaseMatch,
    QueryEmbeddingProvider,
    search_knowledge_base,
)
from app.admin_chatbot.safety import REFUSALS, RefusalReason, screen_question
from app.admin_chatbot.schemas import (
    AnswerSource,
    Audience,
    ChatbotAnswer,
    ChatLanguage,
    ClaudeDecision,
    Department,
    LiveContext,
    LocalizedText,
    StatisticsQuery,
    StatisticsQueryAnswer,
    ToolCall,
    ToolCallsAnswer,
    ToolResult,
    ToolSpec,
)
from app.admin_chatbot.statistics_intent import looks_like_statistics
from app.privacy import redact_direct_identifiers

NO_INFORMATION = {
    "en": "I don't have that information",
    "ar": "ليست لدي هذه المعلومات",
}
MINIMUM_RELEVANCE = float(os.getenv("CHATBOT_MIN_RELEVANCE", DEFAULT_MINIMUM_RELEVANCE))
RETRIEVAL_LIMIT = 5


class StatisticsIntent(Protocol):
    def choose(
        self,
        question: str,
        language: ChatLanguage,
        today: date,
        departments: list[Department],
    ) -> StatisticsQuery | None: ...


class AnswerGenerator(Protocol):
    """`live` is passed only when the core offered live-data tools."""

    def generate(
        self,
        question: str,
        language: ChatLanguage,
        entries: list[KnowledgeBaseMatch],
        live: LiveContext | None = None,
    ) -> ClaudeDecision: ...


def detect_language(text: str) -> ChatLanguage:
    """Choose Arabic or English based on the predominant script in a question."""
    arabic = sum("ARABIC" in unicodedata.name(char, "") for char in text)
    latin = sum(char.isascii() and char.isalpha() for char in text)
    return "ar" if arabic > latin else "en"


class ChatbotService:
    def __init__(
        self,
        database_url: str,
        embedding_provider: QueryEmbeddingProvider,
        answer_generator: AnswerGenerator,
        connection_factory: Callable[..., object] = psycopg.connect,
        minimum_relevance: float = MINIMUM_RELEVANCE,
        statistics_intent: StatisticsIntent | None = None,
    ) -> None:
        self.database_url = database_url
        self.embedding_provider = embedding_provider
        self.answer_generator = answer_generator
        self.connection_factory = connection_factory
        self.minimum_relevance = minimum_relevance
        self.statistics_intent = statistics_intent

    def answer(
        self,
        question: str,
        today: date | None = None,
        departments: list[Department] | None = None,
        audience: Audience = "ADMIN",
        tools: list[ToolSpec] | None = None,
        tool_results: list[ToolResult] | None = None,
    ) -> ChatbotAnswer | StatisticsQueryAnswer | ToolCallsAnswer:
        language = detect_language(question)
        refusal = screen_question(question, audience)
        if refusal is not None:
            return self._refused(language, refusal)
        safe_question = redact_direct_identifiers(question)
        if not safe_question.strip():
            return self._no_information(language)

        tools = tools or []
        live = (
            LiveContext(
                tools,
                tool_results,
                today,
                audience,
                must_use_tools=tool_results is None and looks_like_live_data(safe_question),
            )
            if tools
            else None
        )
        if (
            self.statistics_intent is not None
            and audience == "ADMIN"
            and tool_results is None
            and today is not None
            and looks_like_statistics(safe_question)
        ):
            query = self.statistics_intent.choose(safe_question, language, today, departments or [])
            if query is not None:
                return StatisticsQueryAnswer(language=language, query=query)

        if live is not None and tool_results is None:
            direct = direct_tool_call(
                safe_question,
                {tool.name for tool in tools},
                [(department.name.en, department.name.ar) for department in departments or []],
                language,
            )
            if direct is not None:
                name, arguments = direct
                return ToolCallsAnswer(
                    language=language,
                    calls=[ToolCall(name=name, arguments=arguments)],
                )

        with self.connection_factory(self.database_url, connect_timeout=5) as connection:
            matches = search_knowledge_base(
                connection,
                safe_question,
                language,
                self.embedding_provider,
                limit=RETRIEVAL_LIMIT,
            )

        relevant = [match for match in matches if match.similarity >= self.minimum_relevance]
        # With live-data tools the model can still answer from them.
        if not relevant and live is None:
            return self._no_information(language)

        decision = (
            self.answer_generator.generate(safe_question, language, relevant, live)
            if live
            else self.answer_generator.generate(safe_question, language, relevant)
        )
        if decision.status == "NEED_TOOLS":
            calls = _tool_calls(decision, tools) if tool_results is None else []
            if not calls:
                return self._no_information(language)
            return ToolCallsAnswer(language=language, calls=calls)
        if decision.status == "REFUSED":
            return self._refused(language, decision.refusal_reason or "MEDICAL")
        if decision.status == "NO_INFORMATION":
            return self._no_information(language)

        titles = {
            entry.source_id: LocalizedText(en=entry.title_en, ar=entry.title_ar)
            for entry in relevant
        }
        specs = {tool.name: tool for tool in tools}
        for result in tool_results or []:
            if result.name in specs:
                titles[f"live:{result.name}"] = specs[result.name].title
        allowed = titles
        source_ids = list(dict.fromkeys(decision.source_ids))
        if (
            not decision.answer.strip()
            or not source_ids
            or any(source_id not in allowed for source_id in source_ids)
            or detect_language(decision.answer) != language
        ):
            return self._no_information(language)

        return ChatbotAnswer(
            status="ANSWERED",
            answer=decision.answer.strip(),
            language=language,
            sources=[
                AnswerSource(entryId=source_id, title=allowed[source_id])
                for source_id in source_ids
            ],
        )

    @staticmethod
    def _refused(language: ChatLanguage, reason: RefusalReason) -> ChatbotAnswer:
        return ChatbotAnswer(
            status="REFUSED",
            answer=REFUSALS[reason][language],
            language=language,
            sources=[],
            refusalReason=reason,
        )

    @staticmethod
    def _no_information(language: ChatLanguage) -> ChatbotAnswer:
        return ChatbotAnswer(
            status="NO_INFORMATION",
            answer=NO_INFORMATION[language],
            language=language,
            sources=[],
        )


def _tool_calls(decision: ClaudeDecision, tools: list[ToolSpec]) -> list[ToolCall]:
    """The model's tool calls, limited to offered tools and their own parameters."""
    specs = {tool.name: tool for tool in tools}
    calls: list[ToolCall] = []
    for call in decision.tool_calls:
        spec = specs.get(str(call.get("name")))
        if spec is None:
            continue
        arguments = {
            param: call[param]
            for param in spec.params
            if call.get(param) is not None and call.get(param) != ""
        }
        calls.append(ToolCall(name=spec.name, arguments=arguments))
    return calls[:3]


def configured_chatbot_service() -> ChatbotService:
    """Build providers lazily so importing the FastAPI app needs no API calls."""
    from app.admin_chatbot.answer_generator import ClaudeAnswerGenerator
    from app.admin_chatbot.embeddings import configured_embedding_provider
    from app.admin_chatbot.statistics_intent import ClaudeStatisticsIntent

    return ChatbotService(
        database_url=os.environ["DATABASE_URL"],
        embedding_provider=configured_embedding_provider(),
        answer_generator=ClaudeAnswerGenerator(),
        statistics_intent=ClaudeStatisticsIntent(),
    )
