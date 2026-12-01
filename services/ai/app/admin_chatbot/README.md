# Admin chatbot

The admin assistant answers from the approved hospital-information knowledge base and returns its sources. It refuses medical questions and patient-data requests (KAN-32).

## Files

- `knowledge_base.py`: loads the bilingual CSV and JSON exports, validates their
  structure and metadata, and rejects mismatched or duplicate entries (KAN-21).
- `knowledge_base_store.py`: upserts validated records and normalized language-specific
  vectors into the AI database, refreshing embeddings when their source changes.
- `embeddings.py`: English/Arabic document and query embeddings with Gemini, or a local Ollama model (`EMBEDDING_PROVIDER=ollama`, padded to 1536 numbers); sets the matching relevance threshold.
- `sync_knowledge_base.py`: explicit import command, run after applying the AI migration.
- `retrieval.py`: embeds a question and searches active entries by cosine distance in
  the requested language (KAN-21).
- `answer_generator.py`: the chatbot's prompt and answer tool. Sends Claude the retrieved
  entries only, through `app/llm.py`, and accepts only source IDs from those entries. The
  prompt allows naming a department only for a condition the question names (referrals rule
  in `business.md`).
- `wasla_kan21_sample_knowledge_base.csv`, `wasla_kan21_sample_knowledge_base.json`: the
  approved, synthetic hospital-information entries (44, Arabic and English) that
  `knowledge_base.py` loads; the two files must match. The 8 `referrals` entries (KB-037 to
  KB-044) map conditions to departments and are marked
  `synthetic_demo_pending_clinical_review` until a doctor reviews them. After editing either
  file, run `python -m app.admin_chatbot.sync_knowledge_base` again.
- `safety.py`: the fixed screen run before any provider call (KAN-32). Refuses requests for
  patient data and medical questions in Arabic and English with a fixed bilingual message;
  naming a condition to ask for its department is allowed.
- `statistics_intent.py`: statistics questions (KAN-52). A keyword check spots them; Claude then
  only chooses a fixed query (measure, department from the list the core sends, Cairo date
  range ≤ 92 days), which is validated and returned to the core to run. Claude never sees or
  writes a number.
- `service.py`: screens the question with `safety.py` (and honours a Claude refusal), redacts identifiers with `app/privacy.py`, detects language, applies the relevance threshold, selects a grounded
  answer or localized no-information response, and builds bilingual sources.
- `router.py`: internal `POST /internal/admin/chatbot/answer` endpoint.
