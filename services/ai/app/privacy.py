"""Redact common direct identifiers before questions leave the AI service."""

import re

_EMAIL = re.compile(r"\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b")
_EGYPTIAN_ID = re.compile(r"(?<!\d)\d{14}(?!\d)")
_UUID = re.compile(
    r"\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b"
)
# Separators are spaces, dashes and brackets, never "." (so "13.5 - 17.5" stays), and a
# phone has at least 9 digits (Egyptian mobiles have 11, landlines 10).
_PHONE = re.compile(r"(?<!\w)(?<!\d\.)(?:\+?\d[\d\s()-]{7,}\d)(?!\w)(?!\.\d)")
_PHONE_MIN_DIGITS = 9


def _redact_phone(match: re.Match[str]) -> str:
    digits = sum(character.isdigit() for character in match.group(0))
    return "[REDACTED]" if digits >= _PHONE_MIN_DIGITS else match.group(0)


# The label is case-insensitive but the name must be capitalized, so ordinary words after
# "patient" ("how can a patient book") are kept.
_ENGLISH_NAMED_PATIENT = re.compile(
    r"\b(?i:patient(?:\s+name)?|my name is)\s*[:=]?\s*[A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2}\b"
)
# Arabic has no capitals, so a name is only recognised after an explicit label
# ("اسم المريض") or a colon ("المريض: ..."); "ماذا يحضر المريض" is kept.
_ARABIC_NAMED_PATIENT = re.compile(
    r"(?:(?:اسم المريض|اسم المريضة)\s*[:：=]?|(?:المريض|المريضة)\s*[:：=])\s*"
    r"[\u0621-\u064a]+(?:\s+[\u0621-\u064a]+){0,2}"
)


def redact_direct_identifiers(text: str) -> str:
    """Remove common contact, government-ID, UUID, and labeled patient-name data."""
    redacted = _EMAIL.sub("[REDACTED]", text)
    redacted = _EGYPTIAN_ID.sub("[REDACTED]", redacted)
    redacted = _UUID.sub("[REDACTED]", redacted)
    redacted = _PHONE.sub(_redact_phone, redacted)
    redacted = _ENGLISH_NAMED_PATIENT.sub("[REDACTED]", redacted)
    return _ARABIC_NAMED_PATIENT.sub("[REDACTED]", redacted)
