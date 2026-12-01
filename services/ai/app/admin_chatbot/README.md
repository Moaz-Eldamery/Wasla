# Admin chatbot

The shared grounded hospital assistant answers from approved hospital information and role-scoped core tools. Admins may receive doctor data and aggregate patient counts, never patient-level data; patients may receive only caller-bound self data. Medical interpretation stays refused (KAN-32).

## Files

- `knowledge_base.py`: loads the bilingual CSV and JSON exports, validates their
  structure and metadata, and rejects mismatched or duplicate entries (KAN-21).
- `knowledge_base_store.py`: upserts validated records and normalized language-specific
  vectors into the AI database, refreshing embeddings when their source changes.
- `embeddings.py`: English/Arabic document and query embeddings with Gemini, or a local Ollama model (`EMBEDDING_PROVIDER=ollama`, padded to 1536 numbers); sets the matching relevance threshold.
- `sync_knowledge_base.py`: explicit command, run after applying the AI migrations: seeds entries the database doesn't have yet from the bundled file and refreshes embeddings that changed (for example after switching embedding model). It never overwrites or deactivates an entry: the database is the source of truth.
- `knowledge_base_admin.py`: the admin-editable knowledge base. `KnowledgeBaseEditor` holds the rules (hospital information published at once and re-embedded; referral changes wait for a doctor; a newer change supersedes a waiting one; switch off, never delete); `PostgresRepository` is its SQL over `wasla_ai`.
- `knowledge_base_router.py`: internal routes the core calls for it (`POST /internal/knowledge-base/entries`, `/entries/list|get|update|active`, `/reviews/list|decide`). Answers `status` OK, NOT_FOUND or INVALID; real failures are 503 without details.
- `retrieval.py`: embeds a question and searches active entries by cosine distance in
  the requested language (KAN-21).
- `answer_generator.py`: the chatbot's prompt and answer tool. Sends Claude the retrieved
  entries only, through `app/llm.py`, and accepts only source IDs from those entries. When the
  core offers live hospital-data tools it also sends their list and today's date; on the first
  round the model may answer `NEED_TOOLS` with up to 3 flat tool calls (name plus the shared
  named parameters), and on the second it gets their results and may cite `live:<tool>`. The
  prompt allows naming a department only for a condition the question names (referrals rule
  in `business.md`).
- `wasla_kan21_sample_knowledge_base.csv`, `wasla_kan21_sample_knowledge_base.json`: the starting content (seed only; admins edit the live entries on the website),
  approved, synthetic hospital-information entries (44, Arabic and English) that
  `knowledge_base.py` loads; the two files must match. The 8 `referrals` entries (KB-037 to
  KB-044) map conditions to departments and are marked
  `synthetic_demo_pending_clinical_review` until a doctor reviews them. After editing either
  file, run `python -m app.admin_chatbot.sync_knowledge_base` again.
- `safety.py`: the fixed screen run before any provider call (KAN-32). Refuses medical questions
  and disallowed patient-data requests in Arabic and English; a patient may ask for their own
  tool-bound appointments/visit/results/summaries but may not ask for result interpretation.
- `statistics_intent.py`: statistics questions (KAN-52). A keyword check spots them; Claude then
  only chooses a fixed query (measure, department from the list the core sends, Cairo date
  range ≤ 92 days), which is validated and returned to the core to run. Claude never sees or
  writes a number.
- `service.py`: screens the question with `safety.py` (and honours a Claude refusal), redacts identifiers with `app/privacy.py`, detects language, applies the relevance threshold, selects a grounded
  answer or localized no-information response, and builds bilingual sources. With live-data tools
  (sent by the core, for admins or patients) it returns `TOOL_CALLS` for the core to run (only offered
  tools and their own parameters), then answers from the results; statistics stay admin-only.
- `live_intent.py`: `looks_like_live_data()`, the English/Arabic keyword check for doctor lists,
  schedules, availability, queues/absences, aggregate patient counts and patient-self data; those
  must ask for tools first and cannot be answered from knowledge-base text. Unambiguous directory,
  patient-count and patient-self requests are mapped directly to an offered tool so local models
  cannot skip the lookup; the model still writes the final answer from its result.
- `router.py`: internal `POST /internal/admin/chatbot/answer` endpoint.
