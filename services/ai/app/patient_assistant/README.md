# Patient assistant (symptom checker)

Suggests which department to book from the patient's symptoms. Urgent symptoms are caught by a fixed list first and told to get help now.

**Rule:** Department suggestions use the knowledge base's `referrals` entries (see `business.md`), the same ones the admin chatbot uses. Never say what condition the patient has.

## Files

- `schemas.py`: the request (symptoms + the hospital's clinical departments, nothing about the patient) and the result (outcome + department ID).
- `service.py`: answers `NOT_SYMPTOMS` for messages that try to instruct the assistant (fixed check) or that the model says don't describe symptoms; otherwise redacts identifiers, retrieves the `referrals` knowledge-base entries (reusing the admin chatbot's retrieval and embeddings), and asks Claude, through `app/llm.py`, to say first whether the message describes symptoms at all, then pick one listed department, say unsure, or flag an emergency (urgent always wins). Returns only an outcome and an ID; the core writes what the patient sees.
- `router.py`: internal `POST /internal/patient/symptom-check` (core → AI only). Errors become 503 without details.
