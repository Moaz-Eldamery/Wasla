"""What the symptom checker's AI may say to a patient (business.md, AI features).

The assistant may ask a follow-up question or say, warmly and briefly, why a department fits.
It may never name a condition, guess what someone has, or mention medicines, doses or
treatment. The model is told so; this check is the backstop. A reply that fails is dropped
and the core shows its fixed text instead.
"""

import re

from app.admin_chatbot.schemas import Department

MAX_REPLY_LENGTH = 400

# Naming or guessing a condition, or anything about treatment, in English...
_FORBIDDEN_EN = re.compile(
    # "You (probably) have ..." is a guess; "Do you have a fever?" is a fine question.
    r"(?<!do )(?<!did )(?<!have )\byou (?:probably |likely |may |might |could )?"
    r"(?:have|got|are suffering)\b"
    # Guessing in any form ("sounds like eczema", "could be", "probably").
    r"|\b(?:sounds?|looks?|seems?) like\b|\b(?:could|might|may) be\b|\bprobabl|\blikely\b"
    r"|\bcaused by\b|\bsign of\b|\bsymptom of\b"
    # Condition names: medical endings, and common ones without them.
    r"|\w+itis\b|\w+osis\b|\w+emia\b|\beczema|\bpsoria|\basthma|\bacne\b|\bhypertens"
    r"|\bstroke\b|\bheart attack|\bcold\b|\bcovid|\bstrep"
    r"|diagnos|\binfect|\bvir(?:us|al)\b|\bbacteri|\bcancer|\btumou?r|\bdisease|\bsyndrome"
    r"|\bdisorder|\ballerg|\bmigraine|\bflu\b|\bdiabet|\bpneumonia|\bfractur|\bulcer"
    r"|\bmedic(?:ine|ation)|\bdrug|\bpills?\b|\btablets?\b|\bdos(?:e|age)|\bmg\b|\bantibiotic"
    r"|\bibuprofen|\bparacetamol|\bpanadol|\baspirin|\bcream\b|\bointment"
    r"|\btreat|\bprescri|\bcure\b|\bremed|\btherap",
    re.IGNORECASE,
)
# ...and in Arabic (Modern Standard and Egyptian).
_FORBIDDEN_AR = re.compile(
    r"تشخيص|مصاب|عندك (?:مرض|التهاب|فيروس|حساسية|سكر|ضغط)|يبدو أنك|غالبا عندك|ممكن يكون عندك"
    r"|التهاب|عدوى|فيروس|بكتيري|سرطان|ورم|مرض|متلازمة|حساسية|صداع نصفي|انفلونزا|إنفلونزا"
    r"|سكري|كسر|قرحة|إكزيما|اكزيما|أكزيما|صدفية|ربو|حب الشباب|جلطة|ذبحة|برد|كورونا|أنيميا|انيميا"
    r"|يبدو|غالبا|غالبًا|ربما|ممكن يكون|احتمال|بسبب|علامة على"
    r"|دواء|أدوية|ادوية|دوا\b|علاج|جرعة|حبوب|أقراص|مضاد حيوي|مسكن|كريم|مرهم|روشتة|وصفة",
)
_LINK_OR_CONTACT = re.compile(r"https?://|www\.|@|\d{4,}")


def _names(department: Department) -> list[str]:
    return [name for name in (department.name.en, department.name.ar) if name]


def safe_reply(
    text: str | None,
    departments: list[Department] | None = None,
    chosen_id: str | None = None,
) -> str | None:
    """The reply if a patient may see it, otherwise None (the core then uses fixed text).

    The hospital's own department names are allowed even when they contain a word that is
    otherwise blocked (Cardiology is "أمراض القلب"), but a reply naming any department other
    than the chosen one is dropped, so the words always match the Book button.
    """
    if not text:
        return None
    reply = " ".join(text.split())
    if not reply or len(reply) > MAX_REPLY_LENGTH:
        return None
    checked = reply
    for department in departments or []:
        for name in _names(department):
            pattern = re.compile(re.escape(name), re.IGNORECASE)
            if department.id != chosen_id and pattern.search(checked):
                return None
            checked = pattern.sub(" ", checked)
    if _FORBIDDEN_EN.search(checked) or _FORBIDDEN_AR.search(checked):
        return None
    if _LINK_OR_CONTACT.search(checked):
        return None
    return reply
