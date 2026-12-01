"""Grounded orchestration for the admin chatbot."""

import os
import unicodedata
from collections.abc import Callable
from datetime import date
from typing import Protocol

import psycopg

from app.admin_chatbot.embeddings import DEFAULT_MINIMUM_RELEVANCE
from app.admin_chatbot.retrieval import (
    KnowledgeBaseMatch,
    QueryEmbeddingProvider,
    search_knowledge_base,
)
from app.admin_chatbot.safety import REFUSALS, RefusalReason, screen_question
from app.admin_chatbot.schemas import (
    AnswerSource,
    ChatbotAnswer,
    ChatLanguage,
    ClaudeDecision,
    Department,
    LocalizedText,
    StatisticsQuery,
    StatisticsQueryAnswer,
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
    def generate(
        self, question: str, language: ChatLanguage, entries: list[KnowledgeBaseMatch]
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
    ) -> ChatbotAnswer | StatisticsQueryAnswer:
        language = detect_language(question)
        refusal = screen_question(question)
        if refusal is not None:
            return self._refused(language, refusal)
        safe_question = redact_direct_identifiers(question)
        if not safe_question.strip():
            return self._no_information(language)

        if (
            self.statistics_intent is not None
            and today is not None
            and looks_like_statistics(safe_question)
        ):
            query = self.statistics_intent.choose(safe_question, language, today, departments or [])
            if query is not None:
                return StatisticsQueryAnswer(language=language, query=query)

        with self.connection_factory(self.database_url, connect_timeout=5) as connection:
            matches = search_knowledge_base(
                connection,
                safe_question,
                language,
                self.embedding_provider,
                limit=RETRIEVAL_LIMIT,
            )

        relevant = [match for match in matches if match.similarity >= self.minimum_relevance]
        if not relevant:
            return self._no_information(language)

        decision = self.answer_generator.generate(safe_question, language, relevant)
        if decision.status == "REFUSED":
            return self._refused(language, decision.refusal_reason or "MEDICAL")
        if decision.status == "NO_INFORMATION":
            return self._no_information(language)

        allowed = {entry.source_id: entry for entry in relevant}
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
                AnswerSource(
                    entryId=source_id,
                    title=LocalizedText(
                        en=allowed[source_id].title_en, ar=allowed[source_id].title_ar
                    ),
                )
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
