# Result explanation

Drafts plain-language explanations of lab results in Arabic and English, for the doctor to approve before the patient sees them.

**Rule:** Every number and unit must match the original result.

## Files

- `document.py`: extracts the text of a PDF with `pypdf` (scans and images have none: no draft) and drops the lines that identify the patient before `app/privacy.py` redacts what's left.
- `number_check.py`: flags every number (and number + unit) in the English and Arabic drafts that the report doesn't contain. Reads Arabic-Indic digits and decimal commas.
- `schemas.py`: request (test name + PDF, nothing about the patient) and draft (both texts + flagged numbers, or `UNREADABLE`).
- `service.py`: asks Claude, through `app/llm.py`, for the bilingual draft (no diagnosis or treatment advice, values copied exactly), then runs the number check.
- `router.py`: internal `POST /internal/results/explanation` (core → AI only). Errors become 503 without details.
