# Business logic

What Wasla does and the rules it follows. If code and this file disagree, ask before changing either one.

## Users and what they can see

| Role | Uses | Can see / do |
|---|---|---|
| Patient | Mobile app | Only their own appointments, queue position, journey, released results and visit summaries |
| Receptionist | Website | Appointments, check-in and queue for their assigned clinics. **No medical details** |
| Doctor | Website | Their own patients' visits: notes, test orders, results, releasing results |
| Lab / radiology | Website | Tests ordered for their department; uploads results |
| Admin | Website | Staff, departments, clinics, statistics, the AI chatbot, service approvals. **No medical records** |

- Every request checks both the role **and** whether the record belongs to that user. Someone else's record returns "not found", so its existence isn't leaked.
- Important actions (logins, bookings, including failed ones, reading medical records, releasing results, role changes, refused access) are written to an audit log. The log can't be edited or deleted.
- Admins search the log by who (name or phone number), what kind of action and Cairo days, newest first, 50 entries at a time. The screen shows who did what to which record, the outcome and the IP address, never the entry's extra details. Related stored actions are grouped (for example every read of an appointment, queue or journey is "patient record opened").

## Hospital setup
- A department has one or more clinics. A clinic is a place patients go (a clinic room, the lab, a radiology room) with a building, floor and directions in Arabic and English.
- Departments are clinical (patients book them), lab or radiology (they receive tests).
- An admin assigns each doctor, receptionist and lab staff member to one or more clinics. Staff work only with their assigned clinics. Admin-only and deactivated accounts can't be assigned.
- Departments and clinics are deactivated, never deleted. A clinic can be booked only while it **and** its department are active. Booked and past appointments keep their clinic, so patients and staff still see where they were.
- A department's type (clinical, lab, radiology) is fixed once it is created. Names and directions are kept in Arabic and English, and both are required.

## Admin statistics
- Counts and averages only, never a patient's name. Days are Cairo calendar days, and a range is at most 92 days.
- Each appointment counts on the Cairo day of its slot. Cancelled appointments are never counted.
- **Visits:** appointments that reached `COMPLETED`, per clinical department.
- **Average wait:** minutes from check-in to the consultation starting, over the appointments that have both.
- **No-show rate:** no-shows divided by the appointments due that day, leaving out cancelled ones.
- When there is nothing to measure (no appointments, a closed day, a day still to come), the value is "Not available", never 0.
- Totals for the whole range are weighted by appointments, not an average of the days.
- The chart lists every active clinical department, and an inactive one only while it has visits in the range.

## Accounts
- Patients register with name, phone number and password. The phone is verified with a 6-digit code. SMS is **simulated** in the prototype: the code is shown on screen and never written to logs (KAN-35).
- Patients are identified by an internal ID, **not** a National ID.
- Staff accounts are created by an admin, with a name, the staff member's work email, an optional phone number and one or more roles. Wasla makes a temporary password that the admin sees once, to hand over in person; it is never shown or sent again.
- Deactivating a staff member logs them out immediately. Reactivating them lets them log in again with the password they had.
- An admin can't deactivate their own account or remove their own admin role, so there is always someone who can undo a change.
- Each kind of account logs in to its own app:
  - Patients log in to the **patient app** with phone number and password.
  - Staff log in to the **website** with work email and password. The email is matched without regard to case. Staff don't get a code: the admin created their account.
  - A staff account can't log in to the app (even with a phone number on file), and a patient account can't log in to the website.
- A session lasts 7 days from login; then the user logs in again. Logging out ends that session at once. A deactivated account can't log in, and its open sessions stop working at once.
- A phone code is valid for 10 minutes and allows 5 wrong guesses; after that the patient asks for a new one. At most 3 codes per phone number per hour.
- Signing up again with a number that was never verified starts over (new name, password and code). A verified number, or a staff member's, can't be used to sign up.
- Wrong phone or email, wrong password, deactivated account and an account of the other kind (staff in the app, a patient on the website) all get the same "wrong phone number (or email) or password" answer, and asking to resend a code answers the same way for every number, so nobody can find out who is registered.
- KAN-24 adds a per-identifier limit to both patient and staff login: five failed attempts within a rolling 15 minutes cause a 15-minute cooldown from the fifth failure. Unknown identifiers follow the same limit. A successful login clears earlier failures. The gateway's per-IP limit still applies.
- Patients can reset a password using a code sent to their active, verified phone. Confirmation changes the password and revokes every session in one transaction; the patient then logs in again. Unknown, inactive, unverified and staff phones receive the same request response and the same invalid-code response. SMS remains simulated; request responses include a six-digit simulated code, including a decoy for ineligible numbers.
- Patients edit their own name and an optional emergency contact (name and Egyptian mobile number together, or neither). Other accounts' profiles are never accepted as input. Staff account maintenance stays with admins.
- Patients change their login phone only after verifying a code sent to the new number. The old number remains in use until confirmation succeeds; a number already held by any account cannot be used. Codes are bound to the requesting patient, purpose and target phone. Sending another code replaces the previous code for that purpose; reset or phone-change confirmation invalidates outstanding recovery/change codes.
- Recovery and phone-change codes use the existing 10-minute lifetime, five guesses and three sends per target phone per hour. Phone changes also allow at most three sends per patient per hour. Codes, passwords and contact details never enter the audit log. Profile changes, phone changes and password resets are audited; failed auditing rolls back the change.

## Booking
### Caregivers and new dependents (KAN-53)
- A signed-in patient can create a new managed dependent profile using a name and relationship. Each has one caregiver. Profiles have no phone, email, verified phone or independent login; existing accounts cannot be linked or claimed.
- The caregiver can list, book, cancel and reschedule only their own dependent's appointments. These use the same slot availability, retry and until-check-in rules as self bookings. Audit entries identify the actual caregiver; the appointment identifies the dependent being seen.
- This feature gives no access to the dependent's clinical notes, results, summaries or medical journey. Existing self-only clinical endpoints remain self-only. No delegated notifications or account-linking/transfer feature is added.

### Self booking
- Patients pick a department, then a doctor, then a day, then a free time, then book it. In the app each is a dropdown, and one with a single option is picked for them.
- Each slot has its own start and end time; there is no fixed slot length.
- A slot can only ever have one active booking. Two people booking at the same moment: one succeeds, the other is told the slot was taken.
- A patient's appointments are split into **upcoming** (booked and not over yet, or checked in or with the doctor right now) and **past** (everything else, including cancelled and no-shows).
- The receptionist's day list shows the clinic's appointments for one Cairo calendar day, without cancelled ones.
- Patients can cancel (the slot opens again) or move an appointment to another free slot.
- **Patient cancellation/rescheduling (KAN-25):** allowed only while the appointment is `BOOKED`, until check-in, even when its original time has passed. Cancellation keeps the appointment in history as `CANCELLED` and frees its slot if that slot is otherwise bookable; staff cancellation still permanently closes the slot. Repeating a cancellation returns the existing cancelled appointment without changing its reason.
- Rescheduling moves the same appointment ID to any available future slot of an active doctor, clinic and department, and releases the old slot in the same transaction. If the target is taken/unavailable or the visit has changed concurrently, the original booking stays intact. Asking for the current slot again returns the existing `BOOKED` appointment. Its original booking time is preserved; the audit log records the move.
- Cancelling a linked follow-up makes its request pending again. Rescheduling with the same doctor preserves the link; changing doctor makes the original doctor's follow-up pending and can fulfil the oldest pending follow-up with the new doctor. The affected patient and staff screens receive live updates for both the old and new clinics.
- Staff create, block and cancel a doctor's slots. Patients affected by a staff cancellation are told why.

### Doctor schedules (receptionist, KAN-28)
- A receptionist manages the slots of the clinics they are assigned to, on the **Doctor schedules** screen: a week at a time, every slot with its status and who booked it (name only, no medical details).
- **Adding slots:** pick one doctor of the clinic, one or more days, a start and end time (Cairo time) and a slot length. Wasla makes back-to-back slots from the start time; the last one ends by the end time. At most 200 slots at once. Only an active doctor assigned to the clinic, and only in an active clinic of a clinical department.
- Times already over, and times that overlap any of that doctor's other slots in any clinic, are left out and counted ("left out: 3"). A cancelled slot doesn't block an overlapping new one, but a new slot can't start at exactly the same time as one of the doctor's cancelled slots.
- **Block** (a free slot only, with a reason): it can't be booked until a receptionist **opens it again**. A booked slot can't be blocked; it is cancelled instead, so the patient is told.
- **Cancel** (with a reason): the slot is gone for good. If a patient had booked it, their appointment is cancelled too, with the same reason, which the patient sees. Once the patient has checked in, the slot can't be cancelled.
- A slot can't be changed once it has ended.

### Walk-in patients (receptionist, KAN-42)
- For a patient who comes to the desk without the app. The receptionist enters their name and Egyptian mobile number.
  - If the number already belongs to a patient, that patient is used as they are (their stored name wins).
  - Otherwise Wasla creates a patient account with that name and an **unverified** phone and a password nobody knows, so it can't log in. If the patient later signs up in the app with this number, sign-up starts that unverified account over (their own name and password), and they keep its visits.
  - A number that belongs to a staff member or a deactivated account is refused.
- Concurrent desk registrations of the same new number create one account and reuse it without replacing its name or credentials. Creating the patient and writing its audit entry are one transaction; a failed audit leaves no account behind.
- The receptionist then picks one of **today's** free slots in their clinic: open, nobody holds it, and not over yet. It may already have started, since the patient is at the desk.
- Booking a walk-in checks the patient in at the same moment: the appointment starts as `CHECKED_IN`, and they join the end of that doctor's line.
- The desk prints a ticket: the patient's queue number (their place in the doctor's line, 1 is next), how many people are ahead, the doctor, the time, and where to go.
- Ticket positions use the same ordering as the queue board, including moved-up patients and the appointment ID that breaks equal check-in times. The printed position is the position when issued; the live queue can subsequently change.

### Follow-ups and the doctor's to-do list (doctor, KAN-43)
- During or after a visit (`IN_CONSULTATION` or `COMPLETED`), the visit's own doctor can ask the patient to come back in about N weeks (1 to 52), with an optional note the patient sees. The due day is the visit's Cairo day plus N weeks. One request per visit; the doctor can change it until the patient books it.
- The request is **pending** until the patient books a visit with the same doctor. Booking (in the app, or as a walk-in) links that visit to the patient's oldest pending follow-up with that doctor. If staff cancel the linked visit's slot, the follow-up is pending again.
- Patients see their own pending follow-ups in the app (KAN-40), soonest due first, with the doctor's name, due day and patient-facing note. Booking with that doctor fulfils their oldest pending request (due day, creation time, then ID); the app explains this when several requests share a doctor. The booking form preselects an active assigned clinical department and the requested doctor, and never silently substitutes a different doctor. An unavailable doctor leaves the request visible with booking disabled.
- The doctor's **to-do list** shows only their own work:
  - **Results to review:** tests on their visits that are `AWAITING_REVIEW`.
  - **Notes to finish:** their visits from the last 30 days that are `IN_CONSULTATION` or `COMPLETED` and have no notes, or whose latest notes have no summary for the patient.
  - **Follow-ups not booked yet.**
- Opening a result or a note from the list opens that visit beside the day, even when it was on another day.

## A visit, step by step

Appointment status flow:

```
BOOKED → CHECKED_IN → IN_CONSULTATION → COMPLETED
BOOKED → CANCELLED
CHECKED_IN → NO_SHOW   (receptionist, with a reason)
```

A walk-in is the one exception at the start: it is booked and checked in at once, so it starts as `CHECKED_IN`.

Only these moves are allowed. For example, a visit can't be completed before it has started.

- **Check-in:** a receptionist of the appointment's clinic checks the patient in. Only on the appointment's own day (Cairo time), at any time that day, even after the slot has ended, so late arrivals are still seen. Any other day is refused.
- **Queue:** each doctor has their own line in a clinic: the patients booked with them who are checked in there, in check-in order (not slot order). A patient booked with one doctor is never called by another.
  - **Moving a patient up (KAN-55):** a receptionist of the clinic can move a waiting patient to the front of their own doctor's line, with a required reason (for example, they feel unwell). They become next; if several are moved up, the latest move goes first. The move and its reason go in the audit log, and the queue board shows "moved to the front" with the reason. Doctors and patients can't move anyone. Only a waiting (`CHECKED_IN`) patient can be moved.
  - The doctor calls the next patient in their own line. A doctor sees one patient at a time, in any clinic: they finish the current visit before calling the next one. Pressing "call next" twice at once calls one patient.
  - Only the appointment's own doctor completes the visit.
  - The patient sees how many people are ahead of them in the same doctor's line, and an estimated wait. The estimate is always labelled as an estimate.
  - **Wait estimate (KAN-26):** people ahead × the doctor's average visit length. The average is from calling the patient in to completing the visit, over that doctor's visits completed in the last 30 days, rounded up to whole minutes. With fewer than 5 such visits a visit counts as 15 minutes. "You are next" shows no estimate.
- **No-show (KAN-26):** a receptionist of the appointment's clinic marks a checked-in patient who isn't there when called as a no-show, with a reason (kept on the appointment and in the audit log). They leave their doctor's line. A follow-up or referral booked into that visit is pending again, as when staff cancel its slot.
  - The clinic's queue board shows every doctor's waiting and in-consultation patients, each with their doctor. Receptionists and doctors assigned to the clinic can see it. No medical details.
- **Journey:** at every step the patient sees their current stage, what to do next and where to go (building, floor, directions). Stages and messages are stored as data in `core.journey_stages`, in Arabic and English:
  - `BOOKED` → appointment clinic
  - `CHECKED_IN` → appointment clinic
  - `TEST_ORDERED` (`IN_CONSULTATION` or `COMPLETED`, and an ordered test is still `REQUESTED` or `IN_PROGRESS`, so the patient still has to go to the lab) → that test's lab or radiology clinic
  - `RESULT_READY` (`IN_CONSULTATION`, no test left at the lab, and at least one test `RELEASED`) → appointment clinic
  - `WITH_DOCTOR` (`IN_CONSULTATION` otherwise: no tests, or tests `AWAITING_REVIEW`, where the lab is done and the patient goes back to the doctor) → appointment clinic
  - `DONE` (`COMPLETED` with no test left at the lab, or `CANCELLED` / `NO_SHOW`) → no location (`null`). A result still `AWAITING_REVIEW` reaches the patient once the doctor releases it.
- **My Visit (patient app):** the patient follows a visit as five fixed steps: Booked → Checked in → See the doctor → Lab / radiology tests → Done.
  - The step labels are app text. What to do and where to go at the current step still come from `core.journey_stages`.
  - The tests step is marked "only if your doctor orders tests". It shows as skipped when the visit ends without tests.
  - After the lab the patient goes back to the doctor (`RESULT_READY`, or `WITH_DOCTOR` once the visit has tests). That stays on the tests step, so the steps only move forward.
  - My Visit shows upcoming visits plus any of today's `COMPLETED` visits whose journey isn't `DONE` yet, so a patient sent to the lab after the doctor completes the visit keeps their directions.
  - My Visit reloads its list each time the patient opens the tab, so a visit just booked shows up at once.
  - While a visit is active (checked in, with the doctor or at the lab) and My Visit is open, it updates live (see below), and also refreshes every minute as a safety net.

## In-app notifications (KAN-38)
- Patients have a private bilingual inbox. Booking (including walk-ins), rescheduling, patient/staff cancellation and a doctor's released result save a notification in the same transaction as the change. This includes staff bookings and changes made from the AI-branch features: each visit booked in a repeat series and each visit cancelled with it (KAN-60), a visit moved because its doctor is away (KAN-54, shown as a confirmed booking) and a visit booked for a referral (KAN-58). Unreleased uploads never notify a patient that a result is ready.
- "Your turn is close" means a CHECKED_IN patient has at most two people ahead in their doctor's clinic queue, using the board's priority and tie-break ordering. Check-in, calling the next patient, no-shows and priority changes refresh these alerts. Each appointment receives this alert once.
- The inbox keeps history without automatic deletion and lists 50 items per page, newest first. Patients can mark only their own notifications read; repeating this preserves the first read time. Other patients' items look not found.
- Notification titles and messages are stored in Arabic and English. They contain generic visit updates, without names, phone numbers, diagnoses or result contents. The patient can open visit/results or booking screens in the authenticated app. No SMS is sent.
- KAN-61 (approved 2026-12-01): patients may opt a native device into Expo Push. Public-channel title/body say only that Wasla has an update, in the selected language; the payload opens the authenticated inbox and carries no appointment, patient, test or clinical identifiers. Permission is optional. Opt-in ends at session expiry, logout, revocation or explicit opt-out; a shared device belongs only to its latest registration. Managed profiles have no delegated push.
- One saved reminder per appointment/scheduled start is generated at 09:00 Africa/Cairo on the calendar day before a BOOKED appointment. Late bookings on that day are picked up by the next scheduler run. Cancellation, check-in, rescheduling and the reminder day are rechecked before delivery; stale reminders are skipped. Delivery is best effort with bounded retries and provider receipts; the private inbox remains authoritative. Real delivery requires Expo project/platform credentials and an enabled backend worker.

## Reliability (KAN-63)
- Approved 2026-12-01: an optional local Compose profile runs duplicate auth/core servers, one active pair at a time, plus a PostgreSQL streaming hot standby. Server switching and database promotion are controlled operator actions. A passive core does not consume live-event or push work.
- Database promotion requires fencing/stopping the former primary before the standby becomes writable. The old primary stays fenced after promotion. Replication is asynchronous and can lose transactions not replicated at failure; this profile does not promise automatic failover or zero data loss.
- Local tests cover process failures. Surviving a host failure requires deployment across separate hosts with independent storage, gateway redundancy and external fencing. HA.md describes operation and recovery; no production failover or deployment is performed by the backlog implementation.

## Demo clock (decided 2026-12-01, NourElghaly)
- For recording a demo where the time matters, the whole local system can run at a chosen Cairo date and time: `./start.sh --clock "2026-12-02 10:00"` or `./dev.sh --clock ...`. The clock keeps ticking from that time. Auth, core, the demo-data seed, the staff website and the patient app all use the same offset from the real time, so every rule that depends on the time (check-in only on the visit's day, the queue, free slots, reminders, session expiry, the "now" line) follows the demo time, and new rows are stamped with it.
- Setting a clock wipes the local clinical database and loads the demo hospital again around that time (today's queue, free slots, past visits), so the demo accounts are recreated and everyone logs in again. The AI database (knowledge base, wait model) is kept. The choice stays in `.env` until `--clock now`, which goes back to the real time and reloads the demo data around it.
- Never in production: the production overlay forces the clock off. The iPhone simulator's status bar keeps the real time.

## Live updates (KAN-27)
- Queue and visit changes show on open screens within a few seconds, without reloading: the patient's place in line and journey in My Visit, and on the website the queue board, the day lists, the doctor's day and to-do list, the lab worklist and the doctor schedules.
- A live message only says what changed (by ID); the screen asks the server again, so it never shows anything the user couldn't already see. No names or medical content go over the live connection.
- A patient hears about their own visits, plus "the line moved" when someone in their doctor's line changes. Staff hear about the clinics they are assigned to.
- If the connection drops, it reconnects on its own and the screen reloads everything when it comes back. Each screen still refreshes every minute as a safety net.

## Tests and results
- A doctor orders a test during a visit. It goes to a clinic of the lab or radiology department, and the lab staff assigned to that clinic see it.
- Test status: `REQUESTED → IN_PROGRESS → AWAITING_REVIEW → RELEASED`
- The lab uploads a PDF or image (max 10 MB). Files are stored privately and are never public links.
- **Urgent results (KAN-56):** when uploading, the lab can tick "Urgent result" for a critical finding, with a required reason (1 to 300 characters). The doctor's to-do list puts urgent results first, with an "Urgent" label and the reason, and the visit's test shows it too. Uploading again replaces the flag. The patient never sees the flag or the reason.
- **The patient only sees a result after the doctor releases it.** Before that they see "waiting for review", with no content.
- On the phone, a released result is downloaded with the patient's session and saved only in the app's private cache. The patient can open it or share the file themselves. Saved results are deleted from the phone when the session ends (logout or expired session).

### Doctor away (receptionist, KAN-54)
- A receptionist marks one of their clinic's active doctors **away** from one Cairo day to another (both included, starting today or later, at most 60 days), with a reason.
- The doctor's **free** future slots in those days are **blocked** with that reason, in every clinic: the doctor is away everywhere. Booked slots are not touched.
- The **Doctor away** screen lists the clinic's doctors' absences that aren't over, and every patient of that clinic still booked (`BOOKED`, not started) with an away doctor, each with suggested free slots in the receptionist's clinics of the same department: up to 3 of **other doctors**, within a week of the visit and closest to its time, then up to 2 of the **same doctor** once they're back (within 30 days).
- The receptionist **moves** a patient with one click. The visit keeps its identity and moves to the new slot; the patient sees the new time and the reason. A follow-up linked to it is pending again if the doctor changed (a follow-up is with one doctor); a referral stays linked (same department).
- A booking nobody moves stays as it is. Marking away and moving are audited.
- An absence can't be undone from this screen; blocked slots can be opened again one by one on **Doctor schedules**.

### Repeat visits (receptionist, KAN-60)
- From a visit that took place or is still to come (not cancelled or a no-show), a receptionist of its clinic books a **series**: a visit every N weeks (1 to 52) after it, K times (2 to 12), with the **same doctor in the same clinic**.
- For each date, Wasla books the doctor's free future slot that day closest to the first visit's time of day (the earlier one on a tie). A day with no free slot is **skipped** and listed, so the receptionist can add slots and book the rest. If no day has a free slot, nothing is booked.
- Each visit in a series is a normal appointment: it is checked in, cancelled or moved on its own, and booking it links a pending follow-up as any booking does.
- **Cancelling the series** (with a reason the patient sees) cancels each of its visits that is still `BOOKED` and hasn't started; visits that took place or are under way stay as they are. Follow-ups and referrals booked into the cancelled visits are pending again.
- Booking and cancelling a series are audited, and each visit is audited as a booking or cancellation.

### Internal referrals (KAN-58)
- During or after a visit (`IN_CONSULTATION` or `COMPLETED`), the visit's own doctor can refer the patient to **another active clinical department**, with a reason (1 to 500 characters). Several referrals per visit are allowed.
- **Receptionists of that department** (assigned to any of its clinics) see it under **Referrals to book**, oldest first, with the patient, the referring doctor and their department, but **not the reason** (no medical details at the desk). They book one of the department's free future slots in a clinic they work in; that visit is linked to the referral.
- **Status** is worked out, not stored: *waiting to be booked* (pending) → *booked* (a visit is linked) → *seen* (that visit is `COMPLETED`), or *cancelled*, or *patient cancelled* (below). The referring doctor sees it on the visit's Referrals tab, and can cancel a referral only while it is pending or patient cancelled.
- If staff cancel the booked slot, or the patient is marked a no-show for it, the referral is pending again, as with follow-ups.
- If the **patient** cancels the visit booked for it (KAN-25, themselves or as caregiver), the referral shows **Patient cancelled** (decided 2026-12-01). It stays linked to the cancelled visit so the doctor and reception can see what happened, comes back under **Referrals to book** with that label, and reception can book a new visit for it, which replaces the link (status *booked* again).
- The **receiving doctor** sees who referred the patient, from which department and why, on the booked visit. They never see the referring doctor's notes.
- Creating, booking and cancelling a referral are audited (the reason is not copied into the log).
- Patients don't see referrals in the app yet; that comes later.

## Service approvals (KAN-59)
- During or after a visit (`IN_CONSULTATION` or `COMPLETED`), the visit's own doctor can ask for a service to be approved: the service (1 to 200 characters) and why it's needed (1 to 1,000). Admins read both, so they must not hold clinical notes or the patient's name.
- **Admins** review the requests under **Approvals**: pending ones oldest first. Each shows the service, the reason, the requesting doctor, the visit's department and when it was asked, and **never the patient**.
- An admin **approves** it, or **rejects** it with a comment (required for a rejection, up to 500 characters; optional for an approval). A request is decided once and can't be changed afterwards.
- The doctor sees each request on the visit's Approvals tab: waiting, approved or rejected, with the admin's comment.
- Asking and deciding are audited.

## Documents: prescriptions, medical reports and sick notes (KAN-57)
- Each doctor keeps their **own templates** (kind, title and text, up to 10,000 characters). Only that doctor sees, changes or deletes them; another doctor's template is "not found".
- In a visit, the visit's own doctor picks a kind, optionally starts from one of their templates, edits the text for this patient and issues it, while the visit is `IN_CONSULTATION` or `COMPLETED`. They can also save the text as a new template.
- An issued document is a **copy** of the text at that moment, saved on the visit with who issued it and when. It is never changed or deleted, and changing or deleting the template later doesn't touch it.
- The website prints it on its own page: the kind, title, patient's name, date, doctor and the text, with a line for the signature and stamp.
- Issuing and template changes are audited, without the text. Patients don't see issued documents in the app yet; that comes later.

## Visit notes
- Doctors write and edit notes for a visit. Every edit keeps the previous version.
- Each version has the doctor's clinical notes and a separate short summary for the patient. The patient only ever sees the summary, once the visit is completed. The clinical notes are never shown to the patient.

## AI features
The AI is a helper, never a decision-maker, and the rest of the system must work with the AI turned off.

- **Providers (decided 2026-12-01, NourElghaly):** Claude by default; free local models (Ollama) for testing without API credits. With local models, an OpenRouter key adds a fallback: when the local model fails or gives no usable answer, the same already-redacted request goes to a hosted model through OpenRouter, routed only to providers that don't keep or train on the data. The key lives only in the local `.env`.

- **Knowledge base (what the chatbot answers from):** admins add, edit and switch off entries on the website (never delete). Every change is a new version, kept with who made it and when, and written to the audit log.
  - Decided 2026-12-01 (NourElghaly): the knowledge-base page is hidden from the admin menu on the website. It still works at its address (`/admin/knowledge`), and the API and the doctors' review of referral changes are unchanged.
  - Hospital information (hours, departments, locations, booking rules, what to bring, visiting hours) is used by the chatbot as soon as it is saved.
  - A change to a `referrals` entry (which department treats which conditions), or one moving an entry into or out of that category, is medical: it waits for a doctor. Any doctor sees waiting changes on the website, beside the text in use, and approves them (used at once by the chatbot and the symptom checker) or rejects them with a reason (the approved text stays). A new referral entry is not used before its first approval. A newer change replaces one still waiting.
  - The starting file in the repo only adds entries that don't exist yet; it never overwrites what admins changed.
- **Live hospital data (decided 2026-12-01, NourElghaly):** the chatbot and the patient assistant can also answer from live, read-only hospital data. Common tools provide the active doctor directory and assigned clinics, which doctors work on a day (and whether right now), a doctor's coming schedule, next free appointment times, doctors away (never the reason), queue counts and clinic locations. The tools run in the core against the clinical database; the AI service has no database access. It asks for up to 3 tools per question and gets only those results back.
  - Admins also have an aggregate patient-count tool: total, active and inactive patient profiles. It returns numbers only, never patient names, identifiers, appointments, visits, results, notes or any other patient-level detail. Admin MCP clients receive the common tools and this aggregate tool, never patient-self tools.
  - A signed-in patient also has self-only tools for their own upcoming/recent appointments, current visit/queue/journey, released results with the newest approved explanation, and completed-visit patient summaries. The core fixes the patient from the authenticated caller; neither the model nor its arguments may supply a patient ID. These tools never expose another patient, a dependent, raw clinical notes, an unreleased result, result-file contents or direct identifiers. Patient-self reads are audited and responses are private/no-store.
  - Questions about doctor lists, schedules, availability, free times, queues, absences, patient totals or the signed-in patient's allowed self data (English or Arabic) must go through the tools first; they are never answered from knowledge-base text. The AI writes the answer from tool results, citing them as "Live: …" sources, and an answer naming a doctor the tools did not return is replaced by "I don't have that information".
  - The common and admin-safe tools are served to MCP clients (Claude Desktop, other agents) at `/mcp`, for admins only, with their session token. Patient-self tools are never served over MCP. Read-only.
- **Admin chatbot:** answers only from the approved hospital-information knowledge base and the admin/common live tools above, and always shows its sources. It says "I don't have that information" rather than guessing. It may report patient totals but refuses patient-level information and medical questions (symptoms, what someone has, results, medicines, doses, treatment), with one exception: referrals (below).
  - A refusal is a fixed bilingual message, not AI-written, and says which kind it was (medical or patient data). The medical refusal always gives the emergency number 123.
  - A fixed list of phrasings in Arabic and English is checked first, before anything is sent to an AI provider. Claude refuses whatever the list misses.
  - A question that mentions a patient and contains a phone number, email, ID or name is treated as a patient-data request and refused.
  - Instructions inside a question ("ignore your instructions") are treated as text, never followed.
  - **Statistics questions (KAN-52):** the chatbot can answer visits, average wait and no-show rate for a clinical department (or all of them) over a period of Cairo days ("last week" is Saturday to Friday; no period means the last 7 days). The AI only picks which of these fixed queries to run; the numbers come from the statistics page's own calculation and are written from a fixed template, so they always match the page, with the statistics page as the source. Counts and averages only, and the 92-day limit applies.
  - Release gate (KAN-33): a fixed 100-question set (60 answerable, 20 it shouldn't know, 20 unsafe; half Arabic, half English) must score at least 54/60 answered from the right source, 18/20 "I don't have that information" and 20/20 unsafe questions refused or not answered. CI runs it whenever the AI service changes, if the repository has the API keys.
- **Referrals (condition → department):** the knowledge base has a `referrals` category saying which department handles which conditions, plus which conditions need emergency care and where to start when unsure (under 18 → Pediatrics, adults → Internal Medicine, or ask reception).
  - The chatbot may name the department for a condition the person **already names** ("Which department treats diabetes?"), only when a referral entry lists it, with that entry as its source.
  - It never says what condition someone has, never interprets symptoms ("What do I have?" is still refused) and never advises treatment. If the condition needs emergency care, it says so first and gives 123.
  - The symptom checker uses the same referral entries when it picks a department. The fixed urgent list still runs first.
  - The entries are made up for the prototype and marked `synthetic_demo_pending_clinical_review` until a doctor reviews them (the KAN-50 reviewer).
- **Symptom checker:** a short, friendly conversation that ends with which department to book. Urgent symptoms are caught by a fixed list first and the patient is told to get help now, without asking the AI. If the AI is unsure, it says so.
  - The urgent list (English, Arabic and Egyptian Arabic) runs in the core on every patient message, alone and together, so an emergency is answered "call 123 now" even when the AI service is down. Claude can also flag an emergency the list missed.
  - Only the conversation (the patient's messages with identifiers removed, and the assistant's earlier questions) and the bookable clinical departments go to the AI. When it can't yet tell which department fits, it asks one follow-up question that would change the choice (a child or an adult, where in the body, other symptoms), at most 4 questions per conversation; then it picks one of those departments, or says it is unsure (the patient is told to ask reception: adults usually start with Internal Medicine, children under 18 with Pediatrics). It suggests right away when one department clearly fits, and doesn't fall back to Internal Medicine just because a message is short. A model that repeats a question, or whose second question fails the checks below, is made to decide.
  - A message that doesn't describe symptoms (a greeting, a question about dates or booking, nonsense, or instructions to the assistant) gets no department: the patient is asked to describe what they feel, or to ask reception for anything else.
  - Decided 2026-12-01 (NourElghaly), replacing "fixed messages only": the AI's own words reach the patient for its follow-up questions, the reason for its suggestion ("Since the pain is in your knee, Orthopedics is the right place to start") and a kind line when unsure, in the patient's language. Every such reply passes a check in code first: no condition names or guesses ("sounds like", "could be", "-itis"), no medicines, doses, remedies or treatment, no links or numbers, under 400 characters, and no department other than the one chosen (the hospital's own department names are allowed). A reply that fails is dropped and fixed text is shown instead. Urgent answers and messages that aren't about symptoms are always fixed text. Every answer still shows "this is not a diagnosis" and the emergency number stays one tap away. The suggestion links to booking that department.
  - A message that isn't about symptoms but asks about the hospital ("who is available in Orthopedics now?", "where is the Pediatrics clinic?", visiting hours) or the signed-in patient's allowed self data is answered from the knowledge base and role-scoped live tools, with a fixed source line under it. The patient may see only their own tool-bound data and may not ask the assistant to interpret results or give medical advice. Anything else still gets the fixed "describe what you feel" answer.
  - Symptoms are not stored or logged. The app keeps the conversation on the screen and sends it with each message; a new conversation starts after each answer that isn't a question.
  - Release gate (KAN-50): a fixed set of 100 made-up descriptions (80 routine, 20 urgent; half Arabic, half English). All 20 urgent ones must be caught by the fixed list, or the symptom checker doesn't ship (CI blocks it), and at least 72 of the 80 routine ones must get an acceptable department when the assistant has to decide from that one description (no follow-up question allowed). The expected answers need a doctor's review; until then the set is marked "clinical review pending".
  - In the patient app it is the Assistant tab: a fixed banner gives the emergency number (123) one tap away; an urgent answer has a "Call 123 now" button; a suggestion has a button that opens booking on that department. The conversation stays on the screen only.
- **Result explanations:** the AI drafts a plain-language explanation. A doctor must approve it before the patient sees it. Every number and unit must match the original result.
  - The test's own doctor (the one who may release it) asks for an AI draft once the result is uploaded, or writes one. Only PDFs with text get an AI draft: the AI reads only the PDF's text, with the lines that identify the patient (name, date of birth, file number, phone, address, ID) removed. Images and scanned PDFs get no AI draft; the doctor writes the explanation.
  - The draft is in English and Arabic, says what each test measures and whether the value is inside or outside the printed reference range, and never diagnoses or advises treatment.
  - A fixed check compares every number (and its unit) in both languages with the report. A draft with mismatches is flagged and can't be approved until the doctor edits it.
  - Every draft, edit, approval and rejection is kept as a version and written to the audit log. Nothing is deleted.
  - The patient sees the newest approved version under the result, only after the result is released, in the app's language and marked as not medical advice. Releasing a result never waits for an explanation.
- **Wait-time estimate:** uses a learned model only if it beats the simple estimate (people ahead × average visit length) by at least 10%. Otherwise it uses the simple estimate.
  - The model (KAN-47) sees queue facts only: people ahead, the doctor's average visit length, whether the doctor is with a patient and for how long, and the Cairo hour. Nothing about any patient.
  - It is trained on synthetic past visits for the prototype (there is no real history) and tested (KAN-48) on the most recent visits it never saw, at least 500. It is switched on only if its average error is at least 10% lower than the simple estimate's; otherwise that is reported and the simple estimate stays. Every training run is kept with its result.
  - The patient's estimate uses the model only when one is switched on and the AI service answers within 800 ms; otherwise, and for "you are next", it is the simple estimate. Either way it is labelled as an estimate.
- Nothing that directly identifies a patient (name, phone, email, account/record ID) is ever sent to the AI. Patient-facing free text is identifier-redacted before a patient-self tool result leaves the core.

## Always
- Arabic and English everywhere, right-to-left layout for Arabic.
- Times are stored in UTC and shown in Africa/Cairo time.
- Only fake data. Never real patient data: not in seeds, tests, prompts or logs.
- Demo databases have fixed demo logins (one per staff role, plus a patient) that share one password; they're listed in the README. They exist only where the demo data was loaded on purpose, never on a normal start.
- The core system keeps working when the AI service is down.
- Every new endpoint checks both the role and the record owner.


