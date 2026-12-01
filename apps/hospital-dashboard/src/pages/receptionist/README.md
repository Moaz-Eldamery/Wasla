# Receptionist pages

Screens for receptionists: today's appointments, check-in and the queue board, walk-ins, and doctor schedules.

**Rule:** No medical details on any receptionist screen.

## Files

- `TodayPage.tsx`: `/reception` (KAN-17). It shows:
  - the clinic picker (remembered per browser)
  - today's appointments on the day book, with one-click **Check in** on booked patients and **No-show** on checked-in ones (KAN-26), which asks for a reason in `PatientReasonDialog`
  - the clinic's queue beside it, with **Move to front** on a waiting patient who isn't already next for their doctor (KAN-55), which asks for a reason in `PatientReasonDialog`
  - **Walk-in patient**, which opens `WalkInDialog` (KAN-42)
  - **Repeat visits** on a visit in progress or finished, which opens `RepeatVisitsDialog` (KAN-60)

  Both panels update live (KAN-27), on demand, and every 60 seconds as a safety net.
- `SchedulePage.tsx`: `/reception/schedule` (KAN-28). A week of the clinic's slots, day by day, with who booked each one; previous and next week, and a doctor filter. A slot opens a menu: **Block slot** (free slots), **Open again** (blocked), **Cancel slot** (free, blocked, or booked but not arrived). Slots that are over can't be changed.
- `AddSlotsDialog.tsx`: **Add slots**: one doctor of the clinic, the days of the week on screen (past days can't be ticked), start, end and slot length, with a live count. Reports how many were added and left out.
- `SlotReasonDialog.tsx`: the reason for blocking or cancelling; warns that a booked patient's appointment is cancelled too and that they see the reason.
- `PatientReasonDialog.tsx`: the reason for an action on a waiting patient (a no-show, or moving them to the front), kept in the audit log; shows the server's refusal inside the dialog.
- `WalkInDialog.tsx`: the walk-in in three steps: the patient (name and Egyptian mobile; an existing patient is reused), one of today's free times, then the printable ticket (queue number, people ahead, doctor, time, where to go). Printing shows only the ticket.
- `ReceptionFrame.tsx`: what both screens share: the clinic from the URL or this browser (`useReceptionClinic`), the clinic's doctors (`useClinicDoctors`), and the Today / Doctor schedules / Referrals / Doctor away tabs.
- `schedule.ts`: pure helpers: moving between days, how many slots a run of times makes, writing a mobile number as `+20…`, and which slots a walk-in can take. Test: `schedule.test.ts`.
- `TodayPage.test.tsx`: the whole page against a fake gateway:
  - the now line, check-in, a refused check-in, a no-show with its reason, moving a patient to the front, the queue board updating live and reloading after a reconnect (KAN-27), booking repeat visits with a skipped day (KAN-60), no clinic, Arabic, and signed out
- `AbsencesPage.tsx`: `/reception/absences` (KAN-54). **Mark away**: one of the clinic's doctors, first and last day, reason. **Patients to move**: the clinic's doctors away and each booked patient in those days, with suggested slots as buttons (other doctors first, then the same doctor once back); one click moves the patient.
- `AbsencesPage.test.tsx`: marking a doctor away, and moving a patient to a suggested slot.
- `RepeatVisitsDialog.tsx`: **Repeat visits** (KAN-60), opened from a visit in progress or finished on the Today page: every N weeks, K visits with the same doctor; shows what was booked and the days with nothing free, and the series already booked from that visit, each of which can be cancelled with a reason.
- `ReferralsPage.tsx`: `/reception/referrals` (KAN-58). Referrals to the departments of the receptionist's clinics, oldest first, with the patient and who referred them (never the reason). One whose visit the patient cancelled shows a **Patient cancelled** label and can be booked again. **Book** opens a dialog with the department's free slots for the next 14 days in the receptionist's clinics there.
- `ReferralsPage.test.tsx`: booking a referral into the only free future slot, and the Referrals tab.
- `SchedulePage.test.tsx`: against a fake gateway: the week with a booked and a blocked slot, cancelling a booked slot with a reason, adding slots, and a whole walk-in up to printing the ticket.
