"""Check that every number and unit in a draft appears in the original result (KAN-51).

Every number in the English and Arabic drafts must appear in the report; a number written
with a unit must appear on a report line that also has that unit (so "17.5 g/dL" is right
for "Hemoglobin 11.2 g/dL (13.5 - 17.5)", and "11.2 mmol/L" is not). Arabic-Indic digits and the
Arabic decimal mark are read as their Latin equivalents. Anything that doesn't match is
flagged, and a draft with flags cannot be approved until the doctor fixes it.
"""

import re

_DIGITS = str.maketrans("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹٫", "01234567890123456789.")
_UNITS = (
    r"mg/dl|mmol/l|g/dl|g/l|mg/l|µg/l|ug/l|u/l|iu/l|miu/l|µiu/ml|uiu/ml|ng/ml|ng/dl|pg/ml|"
    r"µmol/l|umol/l|meq/l|fl|pg|%|x10\^9/l|×10\^9/l|x10\^12/l|×10\^12/l|10\^3/µl|10\^3/ul|"
    r"cells/µl|cells/ul|/µl|/ul|mm/hr|mm/h|sec|s|ratio"
)
_NUMBER = re.compile(
    r"(?<![\w.])(\d+(?:[.,]\d+)?)(?:\s*(" + _UNITS + r"))?(?![\w/^])", re.IGNORECASE
)


def _normalize(text: str) -> str:
    return text.translate(_DIGITS)


def _value(raw: str) -> str:
    value = raw.replace(",", ".")
    return value.rstrip("0").rstrip(".") if "." in value else value


def _pairs(text: str) -> list[tuple[str, str | None]]:
    return [
        (_value(number), unit.lower() if unit else None)
        for number, unit in _NUMBER.findall(_normalize(text))
    ]


def flag_mismatches(report: str, drafts: dict[str, str]) -> list[dict[str, str]]:
    """Return each number (with its unit) in a draft that the report doesn't support."""
    numbers: set[str] = set()
    with_units: set[tuple[str, str]] = set()
    for line in report.splitlines():
        pairs = _pairs(line)
        values = {value for value, _ in pairs}
        units = {unit for _, unit in pairs if unit}
        numbers |= values
        with_units |= {(value, unit) for value in values for unit in units}
    flags: list[dict[str, str]] = []
    for language, draft in drafts.items():
        for value, unit in _pairs(draft):
            if value not in numbers or (unit and (value, unit) not in with_units):
                shown = f"{value} {unit}" if unit else value
                flag = {"value": shown, "language": language}
                if flag not in flags:
                    flags.append(flag)
    return flags
