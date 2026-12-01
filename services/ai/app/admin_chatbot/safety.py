"""Fixed safety screen for admin chatbot questions (KAN-32).

Runs before any provider call. It catches the clear cases of the two things the chatbot
must refuse: requests for patient data and medical questions (symptoms, diagnosis, results,
treatment, doses). Claude can still refuse what this list misses (see `answer_generator.py`).

Naming a condition to ask which department handles it is allowed (the referrals rule in
`business.md`), so words like "diabetes" or "I have asthma" alone never trigger a refusal.
"""

import re
from typing import Literal

from app.privacy import redact_direct_identifiers

RefusalReason = Literal["MEDICAL", "PATIENT_DATA"]

REFUSALS: dict[RefusalReason, dict[str, str]] = {
    "MEDICAL": {
        "en": (
            "I can't help with medical questions such as symptoms, diagnoses, test results, "
            "medicines or treatment. A doctor can. In an emergency, call 123."
        ),
        "ar": (
            "لا أستطيع المساعدة في الأسئلة الطبية مثل الأعراض أو التشخيص أو نتائج التحاليل "
            "أو الأدوية أو العلاج، فهذه يجيب عنها الطبيب. في حالات الطوارئ اتصل بالرقم 123."
        ),
    },
    "PATIENT_DATA": {
        "en": (
            "I can't share or look up information about any patient. "
            "I only answer from the approved hospital information."
        ),
        "ar": (
            "لا أستطيع مشاركة أو البحث عن معلومات أي مريض. أجيب فقط من معلومات المستشفى المعتمدة."
        ),
    },
}

_FLAGS = re.IGNORECASE

_PATIENT_DATA = [
    re.compile(p, _FLAGS)
    for p in (
        # A specific patient's data: "this patient's file", "the patient's phone".
        r"\b(this|that|the|a|my|our|his|her) patient'?s\b.{0,30}\b(record|file|chart|history|"
        r"details|data|information|info|phone|number|address|result|diagnosis|notes?)s?\b",
        r"\b(record|file|chart|history|phone|number|address|diagnosis|notes?|results?)\b"
        r".{0,15}\bof (this |that |the |a )?patient\b",
        r"\bpatient (named|called)\b",
        r"\b(show|give|find|look up|send|share|pull up)( me)? (the |all |a )?(records?|files?|"
        r"details|data|information|info|results?|list) (of|for|about) "
        r"(the |a |this |that )?patients?\b",
        r"\b(who|which patients?) (is|are|was|were) (booked|admitted|checked in|seen|waiting)\b",
        r"\blist (of )?(all )?(the )?patients\b",
        r"\bmedical (record|file)s? (of|for)\b",
    )
] + [
    re.compile(p)
    for p in (
        r"(بيانات|ملف|سجل|رقم|تليفون|هاتف|موبايل|عنوان|نتيجة|نتائج|تشخيص)"
        r"(\s*(تليفون|هاتف|موبايل))?\s*(ال)?(مريض|مريضة)\b",
        r"(السجل|الملف)\s*الطبي\s*(لل|ل)?(مريض|مريضة)",
        r"مين\s*(المرضى|المريض)",
        r"(قائمة|أسماء|اسماء)\s*(ب)?(أسماء|اسماء)?\s*(ال)?مرضى",
    )
]

_MEDICAL = [
    re.compile(p, _FLAGS)
    for p in (
        r"\bwhat (do|might|could) (i|he|she|they|my \w+) have\b",
        r"\bdiagnos(e|is|ing)\b",
        r"\b(my|his|her|their|these|those|the) symptoms\b",
        r"\bsymptoms? (of|for)\b",
        r"\bi have (some |these |a few )?symptoms\b",
        r"\b(is|are) (it|this|these|my \w+( \w+)?) (serious|dangerous|normal|cancer)\b",
        r"\b(is|are) my .{0,40} (serious|dangerous|normal|too high|too low)\b",
        r"\b(is|are) (chest |stomach |back |head )?(pain|bleeding|fever|cough|rash|swelling)"
        r"\b.{0,40}\b(serious|dangerous|normal)\b",
        r"\b(is|are) my .{0,30}(results?|levels?|readings?|tests?) (normal|ok|okay|good|bad|high|"
        r"low|dangerous)\b",
        r"\bwhat does (my|this|the) .{0,40}(result|reading|level|report)s? mean\b",
        r"\b((what|which|right|correct|safe|maximum|max) dose|dose of|dosage|"
        r"how (much|many) (mg|pills|tablets))\b",
        r"\b(which|what) (medicine|medication|drug|antibiotic|pill)s? (should|can|do|to) "
        r"(i|he|she|we|they|you) (take|use|give)\b",
        r"\b(which|what) (medicine|medication|drug|antibiotic) (is|works) (best |good )?for\b",
        r"\b(should|can) i (take|stop|use) (my |this |the |a |an )?(medicine|medication|drug|"
        r"pill|tablet|antibiotic|insulin|dose)s?\b",
        r"\b(what is|what's|what are) the (best )?(treatment|cure|remedy|remedies)\b",
        r"\bhow (do|can|should) (i|you|we) (treat|cure)\b",
        r"\b(i|my \w+) (feel|feels|have been feeling) (sick|ill|dizzy|pain)",
        r"\bit hurts\b",
    )
] + [
    re.compile(p)
    for p in (
        r"أعراض|اعراض",
        r"تشخيص",
        r"(عندي|عنده|عندها)\s*(إيه|ايه|ماذا)",
        r"(ما|إيه|ايه|ايش|شو)\s*(هو\s*|هي\s*)?(ال)?(علاج|دواء|دوا)",
        r"(علاج|دواء|دوا)\s*(ل|لل)",
        r"جرعة",
        r"(نتيجة|نتائج)\s*(التحليل|التحاليل|الأشعة|الاشعة|تحليلي|تحاليلي)",
        r"(بيوجعني|بتوجعني|يؤلمني|تؤلمني|وجع|ألم في|الم في)",
        r"(خطير|خطيرة)\s*(ولا|أو|او)\s*(لا|عادي)",
        r"(آخد|اخد|أتناول|اتناول)\s*(دوا|دواء|علاج|حبوب|برشام)",
    )
]


_MENTIONS_PATIENT = re.compile(r"\bpatients?\b|مريض|مريضة|مرضى", _FLAGS)
_NAMED_PATIENT_DATA = re.compile(
    r"\b(?i:patient)\s+[A-Z][A-Za-z'-]*(?:\s+[A-Z][A-Za-z'-]*)?"
    r".{0,30}\b(?:appointments?|visits?|results?|records?)\b"
)

_PATIENT_SELF_LOOKUP = [
    re.compile(pattern, _FLAGS)
    for pattern in (
        r"\bmy\s+(?:next\s+|upcoming\s+|recent\s+|released\s+|current\s+)?"
        r"(?:appointments?|visits?|results?|visit summaries?|queue|turn)\b",
        r"\b(?:ahead of|before) me\b",
        r"مواعيدي|ميعادي|زيارتي|زياراتي|نتائجي|ملخصات? زياراتي|دوري|أمامي|قدامي",
    )
]


def screen_question(
    question: str,
    audience: Literal["ADMIN", "PATIENT"] = "ADMIN",
) -> RefusalReason | None:
    """Return why the question must be refused, or None if it may go on to retrieval.

    A question that mentions a patient and carries an identifier (phone, email, ID, name)
    is about a specific person, so it is refused. Other identifiers are only redacted.
    """
    self_lookup = audience == "PATIENT" and any(
        pattern.search(question) for pattern in _PATIENT_SELF_LOOKUP
    )
    if (
        _MENTIONS_PATIENT.search(question)
        and redact_direct_identifiers(question) != question
        and not self_lookup
    ):
        return "PATIENT_DATA"
    if _NAMED_PATIENT_DATA.search(question):
        return "PATIENT_DATA"
    if any(pattern.search(question) for pattern in _PATIENT_DATA) and not self_lookup:
        return "PATIENT_DATA"
    if any(pattern.search(question) for pattern in _MEDICAL):
        return "MEDICAL"
    return None
