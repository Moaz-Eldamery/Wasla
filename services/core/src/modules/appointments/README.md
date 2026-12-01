# Appointments module (IAppointments)

Slots, booking, cancel and reschedule, walk-ins, follow-ups.

**Rule:** Other modules use this one only through its public service. A slot never has more than one active booking.

## Files

- `appointments.module.ts`: the module. Exports `AppointmentsService` (IAppointments) and `FollowUpsService` (the clinical module's to-do list uses it).
- `appointments.service.ts`: browsing (departments, doctors, free slots), booking, and seeing appointments, with the record-owner checks. `view()` gives other modules the contract's Appointment shape after they've checked the caller themselves. `bookWalkIn()` books one of today's slots for a patient at the desk, already checked in (IQueue's walk-in endpoint calls it). Booking links the patient's pending follow-up with that doctor. Test: `appointments.service.spec.ts`.
- `appointment-changes.service.ts`: patient-owned cancellation and rescheduling (KAN-25), including late BOOKED visits until check-in. Locks the source and destination slots before the appointment; preserves the appointment ID and original booking time, frees the old slot, updates follow-up links and publishes clinic updates with the audit in one transaction. Retries of cancellation or the same destination return the existing visit. Database regressions: `test/scheduling.e2e-spec.ts`.
- `catalog.controller.ts`: `GET /departments`, `/departments/{id}/doctors`, `/doctors/{id}/slots`.
- `appointments.controller.ts`: `POST /appointments`, `GET /me/appointments`, `/appointments/{id}`, `/me/clinics`, `/clinics/{id}/appointments`, `/doctors/me/appointments` (the calling doctor's day, every clinic, cancelled ones left out). Free slots and booking need the clinic **and** its department to be active.
- The controller also serves patient-only `POST /appointments/{id}/cancel` and `/reschedule`; rescheduling reuses the validated slot-ID booking body.
- `appointment.views.ts`: the response shapes from the contract, and the Prisma selects that load them (an appointment includes the staff's `cancelReason`). The clinic shape comes from `shared/clinic.views.ts`.
- `schedule.controller.ts`: `GET` and `POST /clinics/{id}/slots`, `POST /slots/{id}/block`, `/unblock`, `/cancel` (KAN-28), receptionists of the clinic only.
- `schedule.service.ts`: the clinic's schedule with each slot's booking; creating a run of slots (Cairo wall-clock times, past and overlapping times skipped, a per-doctor lock); block, unblock and cancel with a reason. Cancelling a booked slot cancels its appointment with the same reason. Every change is audited (`slot.*`). Test: `schedule.service.spec.ts`.
- `slot-locks.ts`: normalizes and locks slot IDs in a stable order inside the caller's transaction. Booking and walk-in creation validate slot availability after taking this lock; staff block/unblock/cancel take the same lock. Staff cancellation reloads the current booking under the lock so a concurrent booking is cancelled with its reason rather than left on a cancelled slot.
- `schedule.views.ts`: the `ScheduleSlot` and `CreateSlotsResult` shapes, and the select that loads a slot with its booking.
- `follow-ups.controller.ts`: doctor-only `GET` and `PUT /appointments/{id}/follow-up` (KAN-43), and patient-only private/no-store `GET /me/follow-ups` (KAN-40).
- `follow-ups.service.ts`: a visit's follow-up request (create, or change while pending), doctor/patient pending lists, and `linkFollowUp()`, which booking calls inside its transaction. A per-patient/doctor advisory lock serializes requests and claims; due day, creation time and ID define the oldest request. Patient views include an active assigned clinical department for booking, or null for unavailable doctors, and omit internal account fields. Request changes publish an ID-only live event; unexpected write errors are redacted. Tests: `follow-ups.service.spec.ts` and `test/follow-ups.e2e-spec.ts`.
- `dto/booking.dto.ts`: request bodies and query parameters, validated with class-validator.
- `dto/schedule.dto.ts`: the schedule query, the create-slots body and the block/cancel reason.
- `dto/follow-up.dto.ts`: the follow-up body (weeks, optional note).
- `dependent-appointments.controller.ts`: patient-only appointment list/book/cancel/reschedule routes under `/dependents/{id}/appointments`. Responses are private/no-store and contain the ordinary appointment shape only.
- `dependent-access.ts`: verifies the immutable caregiver link and active managed profile, with audited generic 404 denials. It is used only by appointment delegation; clinical ownership is unchanged.

KAN-53 public delegation methods authorize the dependent before the existing booking/change transaction. Booking uses a separate target patient ID while preserving the actual caller in audit entries, retries and slot locking. The generic clinical record routes continue to check the signed-in patient's own ID. Tests: `test/dependents.e2e-spec.ts`.

KAN-40 adds the patient's pending list and booking handoff, retaining the existing oldest-request linking rule.

KAN-38 injects the public NotificationsService into booking, patient changes and staff schedule changes. New bookings/reschedules and cancellations save generic bilingual inbox items inside the same transaction. Walk-in check-in also refreshes near-turn alerts.

Walk-in booking (KAN-37) checks that the doctor remains active, has the DOCTOR role and is assigned to the active clinical clinic. Rejected taken/unavailable slots are audited after rollback; unexpected booking/audit errors are redacted. The real-database walk-in suite verifies booking, immediate check-in, follow-up linking, audit entries and live events commit or roll back together.
