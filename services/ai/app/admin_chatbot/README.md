# Admin chatbot

The admin assistant answers from the approved hospital-information knowledge base and returns its sources. This KAN-22 implementation does not add the separate Sprint 2 refusal behavior.

## Files

- `knowledge_base.py`: loads the bilingual CSV and JSON exports, validates their
  structure and metadata, and rejects mismatched or duplicate entries (KAN-21).
- `knowledge_base_store.py`: upserts validated records and normalized language-specific
  vectors into the AI database, refreshing embeddings when their source changes.
- `embeddings.py`: creates English/Arabic document and query embeddings with Gemini.
- `sync_knowledge_base.py`: explicit import command, run after applying the AI migration.
- `retrieval.py`: embeds a question and searches active entries by cosine distance in
  the requested language (KAN-21).
- `answer_generator.py`: the chatbot's prompt and answer tool. Sends Claude the retrieved
  entries only, through `app/llm.py`, and accepts only source IDs from those entries.
- `wasla_kan21_sample_knowledge_base.csv`, `wasla_kan21_sample_knowledge_base.json`: the
  approved, synthetic hospital-information entries (36, Arabic and English) that
  `knowledge_base.py` loads; the two files must match.
- `service.py`: redacts identifiers with `app/privacy.py`, detects language, applies the relevance threshold, selects a grounded
  answer or localized no-information response, and builds bilingual sources.
- `router.py`: internal `POST /internal/admin/chatbot/answer` endpoint.
