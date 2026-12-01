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
