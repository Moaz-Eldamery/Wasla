import base64
from types import SimpleNamespace

from fastapi.testclient import TestClient

from app.main import app
from app.result_explanation.document import redact_report
from app.result_explanation.number_check import flag_mismatches
from app.result_explanation.router import get_explanation_service
from app.result_explanation.schemas import ClaudeExplanation, ExplanationRequest
from app.result_explanation.service import TOOL_NAME, ClaudeExplainer, ResultExplanationService


def make_pdf(lines: list[str]) -> bytes:
    """A minimal one-page PDF with real text (Helvetica), built by hand for tests."""
    text = (
        "BT /F1 11 Tf 50 750 Td 14 TL "
        + " ".join(f"({line.replace('(', '[').replace(')', ']')}) Tj T*" for line in lines)
        + " ET"
    )
    objects = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R "
        "/Resources << /Font << /F1 5 0 R >> >> >>",
        f"<< /Length {len(text)} >>\nstream\n{text}\nendstream",
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    out = b"%PDF-1.4\n"
    offsets = []
    for number, body in enumerate(objects, 1):
        offsets.append(len(out))
        out += f"{number} 0 obj\n{body}\nendobj\n".encode()
    xref = len(out)
    out += f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode()
    out += b"".join(f"{offset:010d} 00000 n \n".encode() for offset in offsets)
    out += f"trailer << /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF".encode()
    return out


REPORT = [
    "Patient Name: Mona Adel",
    "Date of Birth: 1990-04-12",
    "MRN: 448812",
    "Complete Blood Count",
    "Hemoglobin 11.2 g/dL (13.5 - 17.5)",
    "White cells 6.4 x10^9/L (4.0 - 11.0)",
]


class FakeExplainer:
    def __init__(self, explanation: ClaudeExplanation) -> None:
        self.explanation = explanation
        self.reports: list[str] = []

    def explain(self, test_name: str, report: str) -> ClaudeExplanation:
        self.reports.append(report)
        return self.explanation


def request(pdf: bytes) -> ExplanationRequest:
    return ExplanationRequest(testName="CBC", pdfBase64=base64.b64encode(pdf).decode())


def test_identity_lines_never_reach_claude_and_a_faithful_draft_has_no_flags() -> None:
    explainer = FakeExplainer(
        ClaudeExplanation(
            text_en="Hemoglobin is 11.2 g/dL, below the range of 13.5 to 17.5.",
            text_ar="الهيموجلوبين ١١٫٢ g/dL وهو أقل من المعدل 13.5 إلى 17.5.",
        )
    )

    draft = ResultExplanationService(explainer).draft(request(make_pdf(REPORT)))

    sent = explainer.reports[0]
    assert "Mona" not in sent and "1990" not in sent and "448812" not in sent
    assert "Hemoglobin 11.2 g/dL" in sent
    assert draft.status == "DRAFTED"
    assert draft.flaggedNumbers == []


def test_numbers_or_units_not_in_the_report_are_flagged() -> None:
    explainer = FakeExplainer(
        ClaudeExplanation(
            text_en="Hemoglobin is 12.1 g/dL. White cells 6.4 x10^9/L.",
            text_ar="الهيموجلوبين 11.2 mmol/L",
        )
    )

    draft = ResultExplanationService(explainer).draft(request(make_pdf(REPORT)))

    assert [(f.value, f.language) for f in draft.flaggedNumbers] == [
        ("12.1 g/dl", "en"),
        ("11.2 mmol/l", "ar"),
    ]


def test_scans_and_broken_files_get_no_draft_and_no_claude_call() -> None:
    explainer = FakeExplainer(ClaudeExplanation(text_en="x", text_ar="y"))
    service = ResultExplanationService(explainer)

    assert service.draft(request(make_pdf([]))).status == "UNREADABLE"
    assert service.draft(request(b"not a pdf")).status == "UNREADABLE"
    assert explainer.reports == []


def test_redaction_keeps_results_and_drops_arabic_identity_lines() -> None:
    cleaned = redact_report("اسم المريض: محمد علي\nالهاتف: 01012345678\nالسكر 98 mg/dL")

    assert "محمد" not in cleaned and "01012345678" not in cleaned
    assert "98 mg/dL" in cleaned


def test_number_check_reads_decimal_commas_and_ranges() -> None:
    assert flag_mismatches("HbA1c 6,1 % (4.0-5.6)", {"en": "HbA1c is 6.1 %, range 4 to 5.6"}) == []


def test_the_claude_tool_is_forced_and_the_report_is_sent_as_data() -> None:
    seen = {}

    def create(**req: object) -> object:
        seen.update(req)
        block = SimpleNamespace(
            type="tool_use", name=TOOL_NAME, input={"text_en": "EN", "text_ar": "AR"}
        )
        return SimpleNamespace(content=[block])

    explanation = ClaudeExplainer(SimpleNamespace(messages=SimpleNamespace(create=create))).explain(
        "CBC", "Hemoglobin 11.2 g/dL"
    )

    assert explanation == ClaudeExplanation(text_en="EN", text_ar="AR")
    assert seen["tool_choice"] == {"type": "tool", "name": TOOL_NAME}
    assert "Do not diagnose" in seen["system"]


def test_the_route_hides_provider_errors() -> None:
    class Broken:
        def draft(self, _request: ExplanationRequest) -> object:
            raise RuntimeError("secret provider detail")

    app.dependency_overrides[get_explanation_service] = lambda: Broken()
    try:
        response = TestClient(app).post(
            "/internal/results/explanation", json={"testName": "CBC", "pdfBase64": "AAAA"}
        )
        assert response.status_code == 503
        assert "secret" not in response.text
    finally:
        app.dependency_overrides.clear()


def test_a_unit_counts_for_every_number_on_its_report_line() -> None:
    report = "Hemoglobin 11.2 g/dL (13.5 - 17.5)\nGlucose 98 mg/dL (70 - 100)"

    assert (
        flag_mismatches(report, {"en": "Range 13.5 to 17.5 g/dL; glucose 70 to 100 mg/dL."}) == []
    )
    assert flag_mismatches(report, {"en": "Glucose range up to 100 g/dL."}) == [
        {"value": "100 g/dl", "language": "en"}
    ]
