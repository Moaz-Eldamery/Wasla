# Doctor pages

Screens for doctors: today's patients, call next, visit notes, ordering tests, releasing results, reviewing AI explanations of results, follow-ups and the to-do list.

## Files

- `DoctorPage.tsx`: `/doctor` (KAN-18). It shows:
  - **The doctor's day on the day book**, without the doctor column.
  - **Call next patient** for the chosen clinic, with a count of who's waiting. It stays disabled while a visit is in progress.
  - **The visit panel beside the day.** With no visit in progress, it has two tabs: the clinic's queue (**Waiting**) and the **To-do** list, with a count. A finished visit can be opened from the day with **Open**, and any visit from the to-do list, even on another day.
- `VisitPanel.tsx`: one visit. The header holds the patient and **Finish visit**, which warns first when no notes are saved. Below it are three tabs: Notes, Tests and results, and Follow-up.
- `NotesEditor.tsx`: clinical notes and the patient summary, with an explicit **Save**. Every save is a new version, sent with `baseVersion`.
  - **Drafts:** the unsaved draft survives a reload in this tab only (sessionStorage), and the browser warns before leaving with unsaved changes.
  - **Conflicts:** on `409 VERSION_CONFLICT` it keeps the doctor's text and shows the newer version.
- `TestsSection.tsx`: the visit's tests, with status chips, and the lab's Urgent label and reason (KAN-56).
  - **Results:** **View result** opens the private file in a new tab. **Release to patient** asks for confirmation first.
  - **Ordering:** the order form (a lab or radiology clinic, the test, instructions) shows only while the patient is with the doctor.
  - **Explanation for the patient** opens `ExplanationReview` for any uploaded result.
- `ExplanationReview.tsx`: the explanation review (KAN-44). The result (PDF or image) on one side, the explanation on the other.
  - **Draft with AI** for PDFs (images get a note instead); **Write it yourself** or **Edit** saves a new version in English and Arabic.
  - Numbers the AI got wrong are listed and highlighted, and **Approve** stays disabled until the doctor fixes them. **Reject** discards a draft. Earlier versions are listed under the current one.
- `ToDoPanel.tsx`: the to-do list (KAN-43): results to review, notes to finish (no notes, or no patient summary) and follow-ups not booked yet. Urgent results come first, with the Urgent label, a red edge and the lab's reason (KAN-56). Results and notes open their visit.
- `FollowUpSection.tsx`: the Follow-up tab: come back in N weeks with an optional note for the patient; it can be changed until the patient books it, then it shows the booked visit.
- `DoctorPage.test.tsx`: the page against a fake gateway:
  - call next
  - first notes save, and a save conflict
  - ordering a test
  - releasing a result
  - reviewing an AI explanation: flagged number, edit, approve
  - the warning before finishing without notes
  - an urgent result listed first, then opening a visit from another day from the to-do list and requesting a follow-up
