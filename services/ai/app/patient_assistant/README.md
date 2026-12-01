# Patient assistant (symptom checker)

A short conversation that ends with which department to book. Urgent symptoms are caught by a fixed list first (in the core) and told to get help now.

**Rule:** Department suggestions use the knowledge base's `referrals` entries (see `business.md`), the same ones the admin chatbot uses. Never say what condition the patient has. Anything the model writes for the patient goes through `guardrails.safe_reply` first.

## Files

- `schemas.py`: the request (the newest message, the conversation so far, the hospital's clinical departments and `final`; nothing about the patient) and the result (outcome incl. `ASK`, department ID, and the checked `reply`).
- `service.py`: answers `NOT_SYMPTOMS` for conversations where any patient message tries to instruct the assistant (fixed check) or that the model says aren't about symptoms; otherwise redacts identifiers in the patient's messages, retrieves the `referrals` knowledge-base entries for everything they said (reusing the admin chatbot's retrieval and embeddings), and asks the model, through `app/llm.py`, to ask one follow-up question (`ASK`, not when `final`), pick one listed department by name, say unsure, or flag an emergency (urgent always wins), with a short reply. A question that picks a department and asks nothing counts as a suggestion; a repeated question, or a second one that fails the guardrails, makes it decide (`final`).
- `guardrails.py`: `safe_reply()`, what the model may say to a patient: no condition names or guesses, no medicines or treatment, no links or numbers, at most 400 characters, and no department other than the chosen one (the hospital's own department names are masked before the word checks). Otherwise `None`, and the core shows fixed text.
- `router.py`: internal `POST /internal/patient/symptom-check` (core → AI only). Errors become 503 without details.

When this classifier returns `NOT_SYMPTOMS`, the core may pass the same question to the shared hospital-information assistant. That separate round can use authenticated patient-self tools; the core binds the caller, removes direct identifiers and never offers another patient's data.
