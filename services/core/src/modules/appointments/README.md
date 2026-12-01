# Appointments module (IAppointments)

Slots, booking, cancel and reschedule, walk-ins, follow-ups.

**Rule:** Other modules use this one only through its public service. A slot never has more than one active booking.

## Files

- `appointments.module.ts`: the module. Exports `AppointmentsService` (IAppointments) and `FollowUpsService` (the clinical module's to-do list uses it).
- `appointments.service.ts`: browsing (departments, doctors, free slots), booking, and seeing appointments, with the record-owner checks. `view()` gives other modules the contract's Appointment shape after they've checked the caller themselves. `bookWalkIn()` books one of today's slots for a patient at the desk, already checked in (IQueue's walk-in endpoint calls it). Booking links the patient's pending follow-up with that doctor. Test: `appointments.service.spec.ts`.
- `catalog.controller.ts`: `GET /departments`, `/departments/{id}/doctors`, `/doctors/{id}/slots`.
- `appointments.controller.ts`: `POST /appointments`, `GET /me/appointments`, `/appointments/{id}`, `/me/clinics`, `/clinics/{id}/appointments`, `/doctors/me/appointments` (the calling doctor's day, every clinic, cancelled ones left out). Free slots and booking need the clinic **and** its department to be active.
- `appointment.views.ts`: the response shapes from the contract, and the Prisma selects that load them (an appointment includes the staff's `cancelReason`). The clinic shape comes from `shared/clinic.views.ts`.
- `schedule.controller.ts`: `GET` and `POST /clinics/{id}/slots`, `POST /slots/{id}/block`, `/unblock`, `/cancel` (KAN-28), receptionists of the clinic only.
- `schedule.service.ts`: the clinic's schedule with each slot's booking; creating a run of slots (Cairo wall-clock times, past and overlapping times skipped, a per-doctor lock); block, unblock and cancel with a reason. Cancelling a booked slot cancels its appointment with the same reason. Every change is audited (`slot.*`). Test: `schedule.service.spec.ts`.
- `slot-locks.ts`: normalizes and locks slot IDs in a stable order inside the caller's transaction. Booking and walk-in creation validate slot availability after taking this lock; staff block/unblock/cancel take the same lock. Staff cancellation reloads the current booking under the lock so a concurrent booking is cancelled with its reason rather than left on a cancelled slot.
- `schedule.views.ts`: the `ScheduleSlot` and `CreateSlotsResult` shapes, and the select that loads a slot with its booking.
- `follow-ups.controller.ts`: `GET` and `PUT /appointments/{id}/follow-up` (KAN-43), the visit's own doctor only.
- `follow-ups.service.ts`: a visit's follow-up request (create, or change while pending), the doctor's pending list, and `linkFollowUp()`, which booking calls inside its transaction. Test: `follow-ups.service.spec.ts`.
- `dto/booking.dto.ts`: request bodies and query parameters, validated with class-validator.
- `dto/schedule.dto.ts`: the schedule query, the create-slots body and the block/cancel reason.
- `dto/follow-up.dto.ts`: the follow-up body (weeks, optional note).

Still to come: patients cancelling and rescheduling (KAN-25), and patients seeing their follow-ups in the app (KAN-40).
