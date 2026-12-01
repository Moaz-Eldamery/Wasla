"""Questions that need the hospital's live data (business.md, AI features).

Doctor directories and schedules, appointment availability, queues, aggregate patient counts and
the signed-in patient's own allowed records are never in the knowledge base. A question that looks
like one of these must go through the live-data tools first, so the model cannot invent an answer.
"""

import re

_LIVE = re.compile(
    r"\b(?:availab\w*|on duty|on call|working|works?|shift|schedule\w*|timings?|rota)\b"
    r"|\b(?:now|today|tonight|tomorrow|this (?:week|morning|afternoon|evening))\b"
    r"|\b(?:free|open|next|earliest|soonest|first) (?:slot|time|appointment|opening)s?\b"
    r"|\bslots?\b|\bqueue\b|\bwaiting\b|\bhow long\b.*\bwait\b"
    r"|\b(?:away|on leave|on vacation|off)\b"
    r"|\bwho (?:is|are)\b|\bwhich doctors?\b|\bdoctors? (?:in|at|for|of)\b|\bsurgeons?\b"
    r"|\b(?:docs?|drs?)\b|\ball\b.{0,30}\bdoctors?\b|\blist\b.{0,30}\bdoctors?\b"
    r"|\bhow many\b.{0,25}\b(?:registered\s+)?patients?\b|\bpatient counts?\b"
    r"|\b(?:show|list|give|tell)\b.{0,20}\bmy\s+"
    r"(?:appointments?|visits?|results?|visit summaries?|queue|turn)\b"
    r"|\bmy\s+(?:next|upcoming|recent|released|current)\s+"
    r"(?:appointments?|visits?|results?|visit summaries?|queue|turn)\b"
    r"|^\s*my\s+(?:appointments?|visits?|results?|visit summaries?|queue|turn)\s*[?!.]*\s*$"
    r"|\b(?:ahead of|before) me\b"
    # Arabic (Modern Standard and Egyptian).
    r"|متاح|متوفر|موجود|شغال|مناوب|نوبتجي|الآن|دلوقتي|النهارده|النهاردة|اليوم|بكرة|بكره|غدا|غدًا"
    r"|جدول|أقرب موعد|اقرب موعد|أقرب ميعاد|اقرب ميعاد|مواعيد الدكتور|مواعيد دكتور"
    r"|ميعاد فاضي|موعد متاح"
    r"|طابور|منتظر|انتظار|إجازة|اجازة|مين الدكتور|مين الدكاترة|دكاترة|أطباء|الأطباء"
    r"|عدد المرضى|كام مريض|مواعيدي|ميعادي|زيارتي|زياراتي|نتائجي|ملخصات زياراتي|دوري|أمامي|قدامي",
    re.IGNORECASE,
)


def looks_like_live_data(question: str) -> bool:
    """True when the answer must come from a role-scoped live-data tool."""
    return bool(_LIVE.search(question))


_PATIENT_COUNT = re.compile(
    r"\b(?:registered|active|inactive) patients?\b|\bpatient counts?\b"
    r"|\bhow many patients? (?:are there|do we have|are registered)\b"
    r"|\bmanaged profiles?\b"
    r"|المرضى المسجلين|عدد المرضى|كام مريض|إجمالي المرضى|اجمالي المرضى",
    re.IGNORECASE,
)
_VISIT_SUMMARIES = re.compile(r"\bmy visit summar(?:y|ies)\b|ملخصات? زياراتي", re.IGNORECASE)
_RELEASED_RESULTS = re.compile(
    r"\bmy (?:released )?results?\b|نتائجي|نتيجة تحليلي|نتائج تحاليلي", re.IGNORECASE
)
_CURRENT_VISIT = re.compile(
    r"\bmy (?:current|next) visit\b|\bmy (?:queue|turn)\b|\b(?:ahead of|before) me\b"
    r"|زيارتي الحالية|دوري|أمامي|قدامي",
    re.IGNORECASE,
)
_MY_APPOINTMENTS = re.compile(
    r"\bmy (?:next |upcoming |recent )?appointments?\b|مواعيدي|ميعادي", re.IGNORECASE
)
_DOCTOR_DIRECTORY = re.compile(
    r"\b(?:docs?|drs?)\b|\ball\b.{0,30}\bdoctors?\b|\blist\b.{0,30}\bdoctors?\b"
    r"|\b(?:show|tell|give)\b.{0,30}\bdoctors?\b|كل الدكاترة|قائمة الأطباء|قائمة الدكاترة",
    re.IGNORECASE,
)
_DUTY_TIME = re.compile(
    r"\b(?:today|tomorrow|now|working|on duty|on call|available|schedule|shift)\b"
    r"|اليوم|النهارده|بكرة|دلوقتي|شغال|مناوب|متاح|جدول",
    re.IGNORECASE,
)


def direct_tool_call(
    question: str,
    offered_tools: set[str],
    departments: list[tuple[str, str]],
    language: str,
) -> tuple[str, dict[str, str]] | None:
    """Choose unambiguous role-scoped tools without relying on a small model."""
    choices = (
        ("patient_counts", _PATIENT_COUNT),
        ("my_visit_summaries", _VISIT_SUMMARIES),
        ("my_released_results", _RELEASED_RESULTS),
        ("my_current_visit", _CURRENT_VISIT),
        ("my_appointments", _MY_APPOINTMENTS),
    )
    for name, pattern in choices:
        if name in offered_tools and pattern.search(question):
            return name, {}
    if (
        "doctor_directory" in offered_tools
        and _DOCTOR_DIRECTORY.search(question)
        and not _DUTY_TIME.search(question)
    ):
        department = _department_hint(question, departments, language)
        return "doctor_directory", ({"department": department} if department else {})
    return None


def _department_hint(
    question: str, departments: list[tuple[str, str]], language: str
) -> str | None:
    normalized = question.casefold()
    words = re.findall(r"[\w\u0621-\u064a]+", normalized)
    for name_en, name_ar in departments:
        for name in (name_en, name_ar):
            candidate = name.casefold()
            if candidate in normalized or any(
                len(word) >= 4 and word in candidate for word in words
            ):
                return name_ar if language == "ar" else name_en
    return None
