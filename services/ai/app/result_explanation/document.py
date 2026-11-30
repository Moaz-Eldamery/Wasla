"""Turn an uploaded result PDF into redacted text (KAN-51).

Only PDFs that contain text are explained; scanned PDFs and images get no AI draft (the
doctor writes one). Lines that label who the report is about (name, date of birth, file
number, phone, address, ID) are dropped entirely, and `app.privacy` removes any identifier
left, so nothing that identifies the patient reaches Claude.
"""

import io
import re

from pypdf import PdfReader
from pypdf.errors import PdfReadError

from app.privacy import redact_direct_identifiers

MAX_PAGES = 10
MAX_CHARACTERS = 20_000

_IDENTITY_LINE = re.compile(
    r"^\s*(patient(\s+name)?|name|full name|dob|date of birth|birth date|age/sex|mrn|"
    r"medical record( number| no\.?)?|file (number|no\.?)|national id|id( number| no\.?)?|"
    r"phone|mobile|tel(ephone)?|address|referring (doctor|physician)|requested by|"
    r"الاسم|اسم المريض|اسم المريضة|المريض|تاريخ الميلاد|الرقم القومي|رقم الملف|رقم المريض|"
    r"التليفون|الهاتف|الموبايل|العنوان|الطبيب المحول)\s*[:：-]",
    re.IGNORECASE,
)


class UnreadableDocument(ValueError):
    """The PDF has no extractable text (for example a scan)."""


def extract_text(pdf: bytes) -> str:
    try:
        reader = PdfReader(io.BytesIO(pdf))
        pages = [page.extract_text() or "" for page in reader.pages[:MAX_PAGES]]
    except (PdfReadError, ValueError, KeyError) as error:
        raise UnreadableDocument("The PDF could not be read") from error
    text = "\n".join(pages).strip()
    if len(re.sub(r"\s", "", text)) < 20:
        raise UnreadableDocument("The PDF has no text to explain")
    return text[:MAX_CHARACTERS]


def redact_report(text: str) -> str:
    """Drop identity lines, then redact any identifier left in the remaining lines."""
    kept = [line for line in text.splitlines() if not _IDENTITY_LINE.match(line)]
    return redact_direct_identifiers("\n".join(kept))
