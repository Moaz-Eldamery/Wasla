"""The LLM client: the only code in Wasla that calls a language model.

Every feature asks for one structured answer (a forced tool call with Claude, a JSON-schema
response with a local model), which the feature then validates. Callers must pass text
through `app.privacy.redact_direct_identifiers` first: nothing that identifies a patient is
ever sent. Requests and responses are never logged.

`LLM_PROVIDER` picks the model: `anthropic` (Claude, the default) or `ollama` (a free local
model, for testing without API credits; see services/ai/README.md).
"""

import json
import os
import time
import urllib.error
import urllib.request
from typing import Any, Protocol

from anthropic import Anthropic

MODEL = os.getenv("ANTHROPIC_MODEL", "claude-sonnet-5-5")
TIMEOUT_SECONDS = 20.0

LLM_PROVIDER = os.getenv("LLM_PROVIDER", "anthropic")
OLLAMA_URL = os.getenv("OLLAMA_URL", "http://host.docker.internal:11434").rstrip("/")
OLLAMA_MODEL = os.getenv("OLLAMA_MODEL", "qwen3:8b")
OLLAMA_TIMEOUT_SECONDS = 120.0


class LLMClient(Protocol):
    def call_tool(
        self, *, system: str, tool: dict[str, Any], content: str, max_tokens: int
    ) -> dict[str, Any]: ...


class ClaudeClient:
    """Thin wrapper around Anthropic's Messages API with a forced tool call."""

    def __init__(self, client: Any | None = None, model: str = MODEL) -> None:
        self.client = client or Anthropic(timeout=TIMEOUT_SECONDS, max_retries=0)
        self.model = model

    def call_tool(
        self,
        *,
        system: str,
        tool: dict[str, Any],
        content: str,
        max_tokens: int,
    ) -> dict[str, Any]:
        """Send one user message, force `tool`, and return the tool's input."""
        message = self.client.messages.create(
            model=self.model,
            max_tokens=max_tokens,
            system=system,
            tools=[tool],
            tool_choice={"type": "tool", "name": tool["name"]},
            messages=[{"role": "user", "content": content}],
        )
        tool_use = next(
            (
                block
                for block in message.content
                if getattr(block, "type", None) == "tool_use"
                and getattr(block, "name", None) == tool["name"]
            ),
            None,
        )
        if tool_use is None:
            raise ValueError("Claude did not return the required structured answer")
        return tool_use.input


class OllamaClient:
    """A local model served by Ollama. The tool's input schema becomes the JSON-schema
    `format` of the reply, so the feature gets the same structured answer as from Claude."""

    def __init__(
        self,
        url: str = OLLAMA_URL,
        model: str = OLLAMA_MODEL,
        post: Any | None = None,
    ) -> None:
        self.url = url
        self.model = model
        self.post = post or _post_json

    def call_tool(
        self,
        *,
        system: str,
        tool: dict[str, Any],
        content: str,
        max_tokens: int,
    ) -> dict[str, Any]:
        reply = self.post(
            f"{self.url}/api/chat",
            {
                "model": self.model,
                "stream": False,
                # Reasoning models (qwen3) answer directly; others ignore it.
                "think": False,
                "format": tool["input_schema"],
                "options": {"temperature": 0, "num_predict": max_tokens},
                "messages": [
                    {
                        "role": "system",
                        "content": f"{system}\n\nReply only with JSON for `{tool['name']}`: "
                        f"{tool.get('description', '')}",
                    },
                    {"role": "user", "content": content},
                ],
            },
        )
        try:
            answer = json.loads(reply["message"]["content"])
        except (KeyError, TypeError, json.JSONDecodeError) as error:
            raise ValueError(
                "The local model did not return the required structured answer"
            ) from error
        if not isinstance(answer, dict):
            raise ValueError("The local model did not return the required structured answer")
        return answer


def make_llm(client: Any | None = None, model: str | None = None) -> LLMClient:
    """The configured model. Tests that pass a fake Anthropic client always get Claude."""
    if client is not None or LLM_PROVIDER == "anthropic":
        return ClaudeClient(client, model or MODEL)
    if LLM_PROVIDER == "ollama":
        return OllamaClient()
    raise RuntimeError(f"Unknown LLM_PROVIDER: {LLM_PROVIDER}")


def _post_json(url: str, body: dict[str, Any]) -> dict[str, Any]:
    """POST to Ollama. Retries once: its first request while a model loads can fail."""
    request = urllib.request.Request(
        url,
        data=json.dumps(body).encode(),
        headers={"content-type": "application/json"},
        method="POST",
    )
    for attempt in (1, 2):
        try:
            with urllib.request.urlopen(request, timeout=OLLAMA_TIMEOUT_SECONDS) as response:  # noqa: S310
                return json.loads(response.read())
        except urllib.error.HTTPError:
            if attempt == 2:
                raise
            time.sleep(1)
    raise AssertionError("unreachable")
