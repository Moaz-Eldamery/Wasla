"""Embeddings for bilingual knowledge-base search.

`EMBEDDING_PROVIDER` picks them: `gemini` (the default) or `ollama` (a free local model such
as `bge-m3`, for testing without API credits). Every vector is stored at 1536 numbers: a
shorter local vector is padded with zeros, which leaves its cosine similarity unchanged.
Vectors from different models are never compared: each row records its model, and search
only uses the configured one (so switching provider needs a knowledge-base sync).
"""

import json
import os
import urllib.request
from math import isclose, isfinite, sqrt
from typing import Any

from google import genai
from google.genai import types

SUPPORTED_EMBEDDING_MODEL = "gemini-embedding-2"
SUPPORTED_EMBEDDING_DIMENSIONS = 1536
EMBEDDING_PROVIDER = os.getenv("EMBEDDING_PROVIDER", "gemini")
OLLAMA_URL = os.getenv("OLLAMA_URL", "http://host.docker.internal:11434").rstrip("/")
OLLAMA_EMBEDDING_MODEL = os.getenv("OLLAMA_EMBEDDING_MODEL", "bge-m3")
try:
    EMBEDDING_DIMENSIONS = int(
        os.getenv("GEMINI_EMBEDDING_DIMENSIONS", str(SUPPORTED_EMBEDDING_DIMENSIONS))
    )
except ValueError as error:
    raise RuntimeError("GEMINI_EMBEDDING_DIMENSIONS must be 1536") from error

if EMBEDDING_PROVIDER == "ollama":
    EMBEDDING_MODEL = f"ollama/{OLLAMA_EMBEDDING_MODEL}"
    # Local models score related text lower than Gemini (bge-m3: about 0.55 against 0.35).
    DEFAULT_MINIMUM_RELEVANCE = 0.45
elif EMBEDDING_PROVIDER == "gemini":
    EMBEDDING_MODEL = os.getenv("GEMINI_EMBEDDING_MODEL", SUPPORTED_EMBEDDING_MODEL)
    DEFAULT_MINIMUM_RELEVANCE = 0.65
    if EMBEDDING_MODEL != SUPPORTED_EMBEDDING_MODEL:
        raise RuntimeError(f"Unsupported Gemini embedding model: {EMBEDDING_MODEL}")
else:
    raise RuntimeError(f"Unknown EMBEDDING_PROVIDER: {EMBEDDING_PROVIDER}")
if EMBEDDING_DIMENSIONS != SUPPORTED_EMBEDDING_DIMENSIONS:
    raise RuntimeError("GEMINI_EMBEDDING_DIMENSIONS must be 1536")


class GeminiEmbeddingProvider:
    """Create and validate normalized Gemini document and query embeddings."""

    def __init__(self, client: Any | None = None) -> None:
        self.client = client or genai.Client()

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        return self._embed(texts, "search_document")

    def embed_query(self, text: str) -> list[float]:
        return self._embed([text], "search_query")[0]

    def _embed(self, texts: list[str], task: str) -> list[list[float]]:
        if not texts:
            return []
        # Embedding 2 uses prompt instructions instead of task_type. Separate
        # Content items make the API return one vector for each source text.
        contents = [
            types.Content(parts=[types.Part.from_text(text=f"task: {task} | query: {text}")])
            for text in texts
        ]
        response = self.client.models.embed_content(
            model=EMBEDDING_MODEL,
            contents=contents,
            config=types.EmbedContentConfig(output_dimensionality=EMBEDDING_DIMENSIONS),
        )
        embeddings = response.embeddings or []
        if len(embeddings) != len(texts):
            raise ValueError("Gemini returned an unexpected number of embeddings")
        return [_validate_embedding(item.values) for item in embeddings]


def _validate_embedding(values: list[float]) -> list[float]:
    if len(values) != EMBEDDING_DIMENSIONS:
        raise ValueError(f"Embedding must contain {EMBEDDING_DIMENSIONS} values")
    vector = [float(value) for value in values]
    if not all(isfinite(value) for value in vector):
        raise ValueError("Embedding contains a non-finite value")
    magnitude = sqrt(sum(value * value for value in vector))
    if magnitude == 0:
        raise ValueError("Embedding has zero magnitude")
    if not isclose(magnitude, 1.0, rel_tol=1e-3, abs_tol=1e-3):
        raise ValueError("Gemini returned a non-normalized embedding")
    return vector


class OllamaEmbeddingProvider:
    """A local embedding model served by Ollama, normalized and padded to 1536 numbers."""

    def __init__(
        self, url: str = OLLAMA_URL, model: str = OLLAMA_EMBEDDING_MODEL, post: Any | None = None
    ) -> None:
        self.url = url
        self.model = model
        self.post = post or _post_json

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        return self._embed(texts)

    def embed_query(self, text: str) -> list[float]:
        return self._embed([text])[0]

    def _embed(self, texts: list[str]) -> list[list[float]]:
        if not texts:
            return []
        reply = self.post(f"{self.url}/api/embed", {"model": self.model, "input": texts})
        vectors = reply.get("embeddings") or []
        if len(vectors) != len(texts):
            raise ValueError("The local model returned an unexpected number of embeddings")
        return [_validate_embedding(_pad(_normalize(vector))) for vector in vectors]


def configured_embedding_provider() -> GeminiEmbeddingProvider | OllamaEmbeddingProvider:
    if EMBEDDING_PROVIDER == "ollama":
        return OllamaEmbeddingProvider()
    return GeminiEmbeddingProvider(genai.Client())


def _normalize(values: list[float]) -> list[float]:
    vector = [float(value) for value in values]
    magnitude = sqrt(sum(value * value for value in vector))
    if magnitude == 0 or not isfinite(magnitude):
        raise ValueError("Embedding has zero or non-finite magnitude")
    return [value / magnitude for value in vector]


def _pad(vector: list[float]) -> list[float]:
    if len(vector) > EMBEDDING_DIMENSIONS:
        raise ValueError(f"Local embeddings must have at most {EMBEDDING_DIMENSIONS} values")
    return vector + [0.0] * (EMBEDDING_DIMENSIONS - len(vector))


def _post_json(url: str, body: dict[str, Any]) -> dict[str, Any]:
    request = urllib.request.Request(
        url,
        data=json.dumps(body).encode(),
        headers={"content-type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(request, timeout=60) as response:  # noqa: S310
        return json.loads(response.read())
