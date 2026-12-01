"""Questions that need the hospital's live data (business.md, AI features).

Doctors' schedules, who is on duty, free appointment times, queues and who is away change by
the minute and are never in the knowledge base. A question that looks like one of these must go
through the live-data tools first, so the model can't answer it from knowledge-base text (a small
model otherwise invents names and times that merely sound right).
"""

import re

_LIVE = re.compile(
    r"\b(?:availab\w*|on duty|on call|working|works?|shift|schedule\w*|timings?|rota)\b"
    r"|\b(?:now|today|tonight|tomorrow|this (?:week|morning|afternoon|evening))\b"
    r"|\b(?:free|open|next|earliest|soonest|first) (?:slot|time|appointment|opening)s?\b"
    r"|\bslots?\b|\bqueue\b|\bwaiting\b|\bhow long\b.*\bwait\b"
    r"|\b(?:away|on leave|on vacation|off)\b"
    r"|\bwho (?:is|are)\b|\bwhich doctors?\b|\bdoctors? (?:in|at|for|of)\b|\bsurgeons?\b"
    # Arabic (Modern Standard and Egyptian).
    r"|متاح|متوفر|موجود|شغال|مناوب|نوبتجي|الآن|دلوقتي|النهارده|النهاردة|اليوم|بكرة|بكره|غدا|غدًا"
    r"|جدول|أقرب موعد|اقرب موعد|أقرب ميعاد|اقرب ميعاد|مواعيد الدكتور|مواعيد دكتور"
    r"|ميعاد فاضي|موعد متاح"
    r"|طابور|منتظر|انتظار|إجازة|اجازة|مين الدكتور|مين الدكاترة|دكاترة|أطباء|الأطباء",
    re.IGNORECASE,
)


def looks_like_live_data(question: str) -> bool:
    """True for questions about schedules, availability, free times, queues or absences."""
    return bool(_LIVE.search(question))
