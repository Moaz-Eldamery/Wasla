from types import SimpleNamespace

import pytest

from app.llm import MODEL, ClaudeClient

TOOL = {"name": "submit", "description": "Return a value.", "input_schema": {"type": "object"}}


class FakeMessages:
    def __init__(self, content: list[object]) -> None:
        self.content = content
        self.request: dict | None = None

    def create(self, **request: object) -> object:
        self.request = request
        return SimpleNamespace(content=self.content)


def test_call_tool_forces_the_tool_and_returns_its_input() -> None:
    messages = FakeMessages(
        [
            SimpleNamespace(type="text", text="ignored"),
            SimpleNamespace(type="tool_use", name="submit", input={"value": 1}),
        ]
    )

    result = ClaudeClient(SimpleNamespace(messages=messages)).call_tool(
        system="rules", tool=TOOL, content="question", max_tokens=50
    )

    assert result == {"value": 1}
    assert messages.request == {
        "model": MODEL,
        "max_tokens": 50,
        "system": "rules",
        "tools": [TOOL],
        "tool_choice": {"type": "tool", "name": "submit"},
        "messages": [{"role": "user", "content": "question"}],
    }


def test_call_tool_rejects_a_reply_without_the_forced_tool() -> None:
    messages = FakeMessages([SimpleNamespace(type="tool_use", name="other", input={})])

    with pytest.raises(ValueError, match="required structured answer"):
        ClaudeClient(SimpleNamespace(messages=messages)).call_tool(
            system="rules", tool=TOOL, content="question", max_tokens=50
        )


def test_ollama_turns_the_tool_schema_into_a_json_format_and_returns_the_answer() -> None:
    from app.llm import OllamaClient

    sent: dict = {}

    def post(url: str, body: dict) -> dict:
        sent.update(url=url, body=body)
        return {"message": {"content": '{"value": 2}'}}

    client = OllamaClient(url="http://local:11434", model="qwen2.5:7b", post=post)
    result = client.call_tool(system="rules", tool=TOOL, content="question", max_tokens=50)

    assert result == {"value": 2}
    assert sent["url"] == "http://local:11434/api/chat"
    assert sent["body"]["format"] == TOOL["input_schema"]
    assert sent["body"]["model"] == "qwen2.5:7b"
    assert sent["body"]["options"] == {"temperature": 0, "num_predict": 50}
    assert sent["body"]["think"] is False
    assert sent["body"]["messages"][1] == {"role": "user", "content": "question"}


def test_ollama_rejects_a_reply_that_is_not_a_json_object() -> None:
    from app.llm import OllamaClient

    for content in ("not json", "[1, 2]"):
        client = OllamaClient(post=lambda _url, _body, c=content: {"message": {"content": c}})
        with pytest.raises(ValueError, match="required structured answer"):
            client.call_tool(system="s", tool=TOOL, content="q", max_tokens=5)


def test_a_fake_anthropic_client_always_gets_claude() -> None:
    from app.llm import ClaudeClient, make_llm

    assert isinstance(make_llm(SimpleNamespace(messages=FakeMessages([]))), ClaudeClient)


ANSWER_TOOL = {
    "name": "answer",
    "description": "The answer",
    "input_schema": {"type": "object", "properties": {"text": {"type": "string"}}},
}


def test_openrouter_forces_the_tool_and_denies_data_collection():
    from app.llm import OpenRouterClient

    sent = []

    def post(api_key, body):
        sent.append((api_key, body))
        return {
            "choices": [
                {
                    "message": {
                        "tool_calls": [
                            {"function": {"name": "answer", "arguments": '{"text": "hi"}'}}
                        ]
                    }
                }
            ]
        }

    client = OpenRouterClient(api_key="key", model="anthropic/claude-haiku-5.5", post=post)
    assert client.call_tool(
        system="rules", tool=ANSWER_TOOL, content="question", max_tokens=50
    ) == {"text": "hi"}
    api_key, body = sent[0]
    assert api_key == "key"
    assert body["model"] == "anthropic/claude-haiku-5.5"
    assert body["tool_choice"] == {"type": "function", "function": {"name": "answer"}}
    assert body["tools"][0]["function"]["parameters"] == ANSWER_TOOL["input_schema"]
    assert body["provider"] == {"data_collection": "deny"}
    assert body["messages"] == [
        {"role": "system", "content": "rules"},
        {"role": "user", "content": "question"},
    ]


def test_openrouter_without_the_tool_call_is_an_error():
    import pytest

    from app.llm import OpenRouterClient

    client = OpenRouterClient(
        api_key="key", post=lambda _k, _b: {"choices": [{"message": {"content": "sorry"}}]}
    )
    with pytest.raises(ValueError):
        client.call_tool(system="s", tool=ANSWER_TOOL, content="q", max_tokens=10)


class _Fake:
    def __init__(self, result=None, error=None):
        self.result, self.error, self.calls = result, error, 0

    def call_tool(self, **_request):
        self.calls += 1
        if self.error:
            raise self.error
        return self.result


def test_fallback_is_not_used_when_the_local_model_answers():
    from app.llm import FallbackLLMClient

    local, fallback = _Fake(result={"text": "local"}), _Fake(result={"text": "remote"})
    answer = FallbackLLMClient(local, fallback).call_tool(
        system="s", tool=ANSWER_TOOL, content="q", max_tokens=10
    )
    assert answer == {"text": "local"}
    assert fallback.calls == 0


def test_fallback_answers_when_the_local_model_fails_or_gives_no_usable_answer():
    import urllib.error

    from app.llm import FallbackLLMClient

    for error in (
        urllib.error.URLError("connection refused"),
        TimeoutError(),
        ValueError("The local model did not return the required structured answer"),
    ):
        fallback = _Fake(result={"text": "remote"})
        answer = FallbackLLMClient(_Fake(error=error), fallback).call_tool(
            system="s", tool=ANSWER_TOOL, content="q", max_tokens=10
        )
        assert answer == {"text": "remote"}
        assert fallback.calls == 1


def test_make_llm_adds_openrouter_behind_ollama_only_with_a_key(monkeypatch):
    import app.llm as llm

    monkeypatch.setattr(llm, "LLM_PROVIDER", "ollama")
    monkeypatch.setattr(llm, "OPENROUTER_API_KEY", "")
    assert isinstance(llm.make_llm(), llm.OllamaClient)
    monkeypatch.setattr(llm, "OPENROUTER_API_KEY", "key")
    client = llm.make_llm()
    assert isinstance(client, llm.FallbackLLMClient)
    assert isinstance(client.primary, llm.OllamaClient)
    assert isinstance(client.fallback, llm.OpenRouterClient)
