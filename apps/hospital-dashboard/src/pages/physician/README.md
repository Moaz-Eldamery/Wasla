# Doctor pages

Screens for doctors: today's patients, call next, visit notes, ordering tests, releasing results and reviewing AI explanations of results; later the to-do list.

## Files

- `DoctorPage.tsx`: `/doctor` (KAN-18). It shows:
  - **The doctor's day on the day book**, without the doctor column.
  - **Call next patient** for the chosen clinic, with a count of who's waiting. It stays disabled while a visit is in progress.
  - **The visit panel beside the day.** With no visit in progress, it shows the clinic's queue. A finished visit can be opened from the day with **Open**.
- `VisitPanel.tsx`: one visit. The header holds the patient and **Finish visit**, which warns first when no notes are saved. Below it are two tabs: Notes, and Tests and results.
- `NotesEditor.tsx`: clinical notes and the patient summary, with an explicit **Save**. Every save is a new version, sent with `baseVersion`.
  - **Drafts:** the unsaved draft survives a reload in this tab only (sessionStorage), and the browser warns before leaving with unsaved changes.
  - **Conflicts:** on `409 VERSION_CONFLICT` it keeps the doctor's text and shows the newer version.
- `TestsSection.tsx`: the visit's tests, with status chips.
  - **Results:** **View result** opens the private file in a new tab. **Release to patient** asks for confirmation first.
  - **Ordering:** the order form (a lab or radiology clinic, the test, instructions) shows only while the patient is with the doctor.
  - **Explanation for the patient** opens `ExplanationReview` for any uploaded result.
- `ExplanationReview.tsx`: the explanation review (KAN-44). The result (PDF or image) on one side, the explanation on the other.
  - **Draft with AI** for PDFs (images get a note instead); **Write it yourself** or **Edit** saves a new version in English and Arabic.
  - Numbers the AI got wrong are listed and highlighted, and **Approve** stays disabled until the doctor fixes them. **Reject** discards a draft. Earlier versions are listed under the current one.
- `DoctorPage.test.tsx`: the page against a fake gateway:
  - call next
  - first notes save, and a save conflict
  - ordering a test
  - releasing a result
  - reviewing an AI explanation: flagged number, edit, approve
  - the warning before finishing without notes
