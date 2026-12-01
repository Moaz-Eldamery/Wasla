# Doctor pages

Screens for doctors: today's patients, call next, visit notes, ordering tests, releasing results, reviewing AI explanations of results, follow-ups and the to-do list.

## Files

- `DoctorPage.tsx`: `/doctor` (KAN-18). It shows:
  - **The doctor's day on the day book**, without the doctor column.
  - **Call next patient** for the chosen clinic, with a count of who's waiting. It stays disabled while a visit is in progress.
  - **The visit panel beside the day.** With no visit in progress, it has two tabs: the clinic's queue (**Waiting**) and the **To-do** list, with a count. A finished visit can be opened from the day with **Open**, and any visit from the to-do list, even on another day.
- `VisitPanel.tsx`: one visit. The header holds the patient and **Finish visit**, which warns first when no notes are saved. Below it are six tabs (scrollable on narrow screens): Notes, Tests and results, Follow-up, Referrals, Approvals and Documents. A visit booked for a referral shows who referred the patient, from which department and why (KAN-58).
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
- `KnowledgeReview.tsx`: `KnowledgeReviewBanner`, shown on the doctor's day only when admins' changes to the chatbot's referral entries are waiting, and `KnowledgeReviewPage` at `/doctor/knowledge-review`: each change beside the text in use, **Approve**, or **Reject** with a required comment.
- `ToDoPanel.tsx`: the to-do list (KAN-43): results to review, notes to finish (no notes, or no patient summary) and follow-ups not booked yet. Urgent results come first, with the Urgent label, a red edge and the lab's reason (KAN-56). Results and notes open their visit.
- `FollowUpSection.tsx`: the Follow-up tab: come back in N weeks with an optional note for the patient; it can be changed until the patient books it, then it shows the booked visit.
- `ReferralsSection.tsx`: the Referrals tab (KAN-58): refer the patient to another clinical department with a reason, and follow each referral's status (waiting to be booked, booked with its visit, seen, cancelled, patient cancelled). A pending or patient-cancelled one can be cancelled.
- `ApprovalsSection.tsx`: the Approvals tab (KAN-59): ask the admins to approve a service (service and reason, no clinical notes), and see each request's decision and the admin's comment.
- `DocumentsSection.tsx`: the Documents tab (KAN-57). Issue a prescription, medical report or sick note: pick the kind, optionally start from one of your templates, edit the text and **Issue and print**; or **Save as a new template**. Lists what was issued in the visit, each with **Print**. **Manage my templates** adds, edits and deletes templates. `printDocument` opens the document on its own page (every value escaped) and asks the browser to print.
- `DoctorPage.test.tsx`: the page against a fake gateway:
  - call next
  - first notes save, and a save conflict
  - ordering a test
  - releasing a result
  - reviewing an AI explanation: flagged number, edit, approve
  - the warning before finishing without notes
  - an urgent result listed first, then opening a visit from another day from the to-do list and requesting a follow-up
  - issuing a sick note from an edited template and printing it, and adding a template (KAN-57)
  - the referred-by banner, and referring a patient to another department (KAN-58)
  - asking for a service approval next to a rejected one with the admin's comment (KAN-59)
