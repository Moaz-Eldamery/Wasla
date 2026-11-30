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
