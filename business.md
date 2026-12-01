# Business logic

What Wasla does and the rules it follows. If code and this file disagree, ask before changing either one.

## Users and what they can see

| Role | Uses | Can see / do |
|---|---|---|
| Patient | Mobile app | Only their own appointments, queue position, journey, released results and visit summaries |
| Receptionist | Website | Appointments, check-in and queue for their assigned clinics. **No medical details** |
| Doctor | Website | Their own patients' visits: notes, test orders, results, releasing results |
| Lab / radiology | Website | Tests ordered for their department; uploads results |
| Admin | Website | Staff, departments, clinics, statistics, the AI chatbot. **No medical records** |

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
- Patients register with name, phone number and password. The phone is verified with a 6-digit code. SMS is **simulated** in the prototype: the code is shown on screen and in the logs.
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
- **No-show (KAN-26):** a receptionist of the appointment's clinic marks a checked-in patient who isn't there when called as a no-show, with a reason (kept on the appointment and in the audit log). They leave their doctor's line. A follow-up booked into that visit is pending again, as when staff cancel its slot.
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
- Patients have a private bilingual inbox. Booking (including walk-ins), rescheduling, patient/staff cancellation and a doctor's released result save a notification in the same transaction as the change. Unreleased uploads never notify a patient that a result is ready.
- "Your turn is close" means a CHECKED_IN patient has at most two people ahead in their doctor's clinic queue, using the board's priority and tie-break ordering. Check-in, calling the next patient, no-shows and priority changes refresh these alerts. Each appointment receives this alert once.
- The inbox keeps history without automatic deletion and lists 50 items per page, newest first. Patients can mark only their own notifications read; repeating this preserves the first read time. Other patients' items look not found.
- Notification titles and messages are stored in Arabic and English. They contain generic visit updates, without names, phone numbers, diagnoses or result contents. The patient can open visit/results or booking screens in the authenticated app. No SMS is sent.
- KAN-61 (approved 2026-12-01): patients may opt a native device into Expo Push. Public-channel title/body say only that Wasla has an update, in the selected language; the payload opens the authenticated inbox and carries no appointment, patient, test or clinical identifiers. Permission is optional. Opt-in ends at session expiry, logout, revocation or explicit opt-out; a shared device belongs only to its latest registration. Managed profiles have no delegated push.
- One saved reminder per appointment/scheduled start is generated at 09:00 Africa/Cairo on the calendar day before a BOOKED appointment. Late bookings on that day are picked up by the next scheduler run. Cancellation, check-in, rescheduling and the reminder day are rechecked before delivery; stale reminders are skipped. Delivery is best effort with bounded retries and provider receipts; the private inbox remains authoritative. Real delivery requires Expo project/platform credentials and an enabled backend worker.

## Reliability (KAN-63)
- Approved 2026-12-01: an optional local Compose profile runs duplicate auth/core servers, one active pair at a time, plus a PostgreSQL streaming hot standby. Server switching and database promotion are controlled operator actions. A passive core does not consume live-event or push work.
- Database promotion requires fencing/stopping the former primary before the standby becomes writable. The old primary stays fenced after promotion. Replication is asynchronous and can lose transactions not replicated at failure; this profile does not promise automatic failover or zero data loss.
- Local tests cover process failures. Surviving a host failure requires deployment across separate hosts with independent storage, gateway redundancy and external fencing. HA.md describes operation and recovery; no production failover or deployment is performed by the backlog implementation.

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

## Visit notes
- Doctors write and edit notes for a visit. Every edit keeps the previous version.
- Each version has the doctor's clinical notes and a separate short summary for the patient. The patient only ever sees the summary, once the visit is completed. The clinical notes are never shown to the patient.

## AI features
The AI is a helper, never a decision-maker, and the rest of the system must work with the AI turned off.

- **Admin chatbot:** answers only from the approved hospital-information knowledge base, and always shows its sources. It says "I don't have that information" rather than guessing. It refuses medical questions and requests for patient data.
- **Symptom checker:** suggests a department. Urgent symptoms are caught by a fixed list first and the patient is told to get help now, without asking the AI. If the AI is unsure, it says so.
  - Until it is built, the patient app's Assistant tab is a placeholder. It shows a greeting saying the assistant is coming soon, the input is disabled, and nothing is sent anywhere. A fixed banner gives the emergency number (123).
- **Result explanations:** the AI drafts a plain-language explanation. A doctor must approve it before the patient sees it. Every number and unit must match the original result.
- **Wait-time estimate:** uses a learned model only if it beats the simple estimate (people ahead × average visit length) by at least 10%. Otherwise it uses the simple estimate.
- Nothing that identifies a patient (name, phone, ID) is ever sent to the AI.

## Always
- Arabic and English everywhere, right-to-left layout for Arabic.
- Times are stored in UTC and shown in Africa/Cairo time.
- Only fake data. Never real patient data: not in seeds, tests, prompts or logs.
- Demo databases have fixed demo logins (one per staff role, plus a patient) that share one password; they're listed in the README. They exist only where the demo data was loaded on purpose, never on a normal start.
- The core system keeps working when the AI service is down.
- Every new endpoint checks both the role and the record owner.


