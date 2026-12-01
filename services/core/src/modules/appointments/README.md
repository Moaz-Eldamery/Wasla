# Appointments module (IAppointments)

Slots, booking, cancel and reschedule, walk-ins, follow-ups.

**Rule:** Other modules use this one only through its public service. A slot never has more than one active booking.

## Files

- `appointments.module.ts`: the module. Exports `AppointmentsService` (IAppointments) and `FollowUpsService` (the clinical module's to-do list uses it).
- `appointments.service.ts`: browsing (departments, doctors, free slots), booking, and seeing appointments, with the record-owner checks. `view()` gives other modules the contract's Appointment shape after they've checked the caller themselves. `bookWalkIn()` books one of today's slots for a patient at the desk, already checked in (IQueue's walk-in endpoint calls it). Booking links the patient's pending follow-up with that doctor. Test: `appointments.service.spec.ts`.
- `catalog.controller.ts`: `GET /departments`, `/departments/{id}/doctors`, `/doctors/{id}/slots`, and `POST /assistant/symptom-check`.
- `appointments.controller.ts`: `POST /appointments`, `GET /me/appointments`, `/appointments/{id}`, `/me/clinics`, `/clinics/{id}/appointments`, `/doctors/me/appointments` (the calling doctor's day, every clinic, cancelled ones left out). Free slots and booking need the clinic **and** its department to be active.
- `appointment.views.ts`: the response shapes from the contract, and the Prisma selects that load them (an appointment includes the staff's `cancelReason`). The clinic shape comes from `shared/clinic.views.ts`.
- `schedule.controller.ts`: `GET` and `POST /clinics/{id}/slots`, `POST /slots/{id}/block`, `/unblock`, `/cancel` (KAN-28), receptionists of the clinic only.
- `schedule.service.ts`: the clinic's schedule with each slot's booking; creating a run of slots (Cairo wall-clock times, past and overlapping times skipped, a per-doctor lock); block, unblock and cancel with a reason. Cancelling a booked slot cancels its appointment with the same reason. Every change is audited (`slot.*`). Test: `schedule.service.spec.ts`.
- `schedule.views.ts`: the `ScheduleSlot` and `CreateSlotsResult` shapes, and the select that loads a slot with its booking.
- `follow-ups.controller.ts`: `GET` and `PUT /appointments/{id}/follow-up` (KAN-43), the visit's own doctor only.
- `referrals.controller.ts`: internal referrals (KAN-58). Doctors: `POST` and `GET /appointments/{id}/referrals`, `POST /referrals/{id}/cancel`. Receptionists: `GET /referrals`, `POST /referrals/{id}/book`.
- `referrals.service.ts`: makes a referral (the visit's own doctor, an `IN_CONSULTATION` or `COMPLETED` visit, another active clinical department), lists a visit's referrals and the one it was booked for, cancels a pending one, lists pending referrals to a receptionist's departments without the reason, and books one: a free future slot of that department in one of the receptionist's clinics, created and linked in one transaction (also links a follow-up and publishes a live event). Status is worked out by `referralStatus()`. Test: `referrals.service.spec.ts`.
- `dto/referral.dto.ts`: the referral (department, reason 1–500) and booking (slot) bodies.
- `absences.controller.ts`: a doctor away (KAN-54), receptionists of the clinic: `GET` and `POST /clinics/{id}/absences`, `POST /appointments/{id}/reassign`.
- `absences.service.ts`: marks a clinic's doctor away for some Cairo days (blocks their free future slots in every clinic, under the per-doctor slot lock), lists the clinic's absences and the bookings in them with suggested slots (other doctors of the department first, closest to the visit's time, then the same doctor once back), and moves a booking to a chosen slot with the absence's reason. Test: `absences.service.spec.ts`.
- `dto/absence.dto.ts`: the absence (doctor, Cairo days, reason 1–300) and the move (slot) bodies.
- `appointment.views.ts`: since KAN-54 an appointment also carries `rescheduledAt` and `rescheduleReason`.
- `series.controller.ts`: repeat visits (KAN-60), receptionists of the visit's clinic: `POST` and `GET /appointments/{id}/series`, `POST /series/{id}/cancel`.
- `series.service.ts`: books a series from a visit (every N weeks, K visits, same doctor and clinic; each at the free slot closest to the visit's time of day via `closestSlot()`; days with none are skipped; nothing is booked if no day has one), lists a visit's series, and cancels a series' upcoming booked visits with a reason. Holds the per-doctor slot lock while booking. Test: `series.service.spec.ts`.
- `dto/series.dto.ts`: the series (every 1–52 weeks, 2–12 visits) and cancel (reason 1–300) bodies.
- `follow-ups.service.ts`: a visit's follow-up request (create, or change while pending), the doctor's pending list, and `linkFollowUp()`, which booking calls inside its transaction. Test: `follow-ups.service.spec.ts`.
- `symptom-checker.service.ts`: `POST /assistant/symptom-check` (patients, KAN-49). Runs the fixed urgent list first (no AI), otherwise sends only the symptoms and the bookable clinical departments to the AI service through the shared AI client, and answers with fixed bilingual messages and the department to book (or, for a message that isn't about symptoms, a request to describe them). Test: `symptom-checker.service.spec.ts`.
- `urgent-symptoms.ts`: the fixed urgent-symptom list in English, Arabic and Egyptian Arabic, with Arabic spelling normalized. Tests: `urgent-symptoms.spec.ts`, and `urgent-symptoms.test-set.spec.ts`, the KAN-50 gate: all 20 urgent cases in `services/ai/tests/symptom_checker_test_set.json` caught and none of the 80 routine ones.
- `dto/booking.dto.ts`: request bodies and query parameters, validated with class-validator.
- `dto/schedule.dto.ts`: the schedule query, the create-slots body and the block/cancel reason.
- `dto/follow-up.dto.ts`: the follow-up body (weeks, optional note).

Still to come: patients cancelling and rescheduling (KAN-25), and patients seeing their follow-ups in the app (KAN-40).
