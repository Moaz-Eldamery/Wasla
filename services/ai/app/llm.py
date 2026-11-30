"""The Claude client: the only code in Wasla that calls the LLM.

Every feature asks Claude for one forced tool call, so the answer always comes back
as structured input that the feature validates. Callers must pass text through
`app.privacy.redact_direct_identifiers` first: nothing that identifies a patient is
ever sent. Requests and responses are never logged.
"""

import os
from typing import Any

from anthropic import Anthropic

MODEL = os.getenv("ANTHROPIC_MODEL", "claude-sonnet-5-5")
TIMEOUT_SECONDS = 20.0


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
