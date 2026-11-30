# Appointments module (IAppointments)

Slots, booking, cancel and reschedule, walk-ins, follow-ups.

**Rule:** Other modules use this one only through its public service. A slot never has more than one active booking.

## Files

- `appointments.module.ts`: the module. Exports `AppointmentsService` (IAppointments).
- `appointments.service.ts`: browsing (departments, doctors, free slots), booking, and seeing appointments, with the record-owner checks. `view()` gives other modules the contract's Appointment shape after they've checked the caller themselves. Test: `appointments.service.spec.ts`.
- `catalog.controller.ts`: `GET /departments`, `/departments/{id}/doctors`, `/doctors/{id}/slots`, and `POST /assistant/symptom-check`.
- `appointments.controller.ts`: `POST /appointments`, `GET /me/appointments`, `/appointments/{id}`, `/me/clinics`, `/clinics/{id}/appointments`, `/doctors/me/appointments` (the calling doctor's day, every clinic, cancelled ones left out). Free slots and booking need the clinic **and** its department to be active.
- `symptom-checker.service.ts`: `POST /assistant/symptom-check` (patients, KAN-49). Runs the fixed urgent list first (no AI), otherwise sends only the symptoms and the bookable clinical departments to the AI service through the shared AI client, and answers with fixed bilingual messages and the department to book. Test: `symptom-checker.service.spec.ts`.
- `urgent-symptoms.ts`: the fixed urgent-symptom list in English, Arabic and Egyptian Arabic, with Arabic spelling normalized. Tests: `urgent-symptoms.spec.ts`, and `urgent-symptoms.test-set.spec.ts`, the KAN-50 gate: all 20 urgent cases in `services/ai/tests/symptom_checker_test_set.json` caught and none of the 80 routine ones.
- `appointment.views.ts`: the response shapes from the contract, and the Prisma selects that load them. The clinic shape comes from `shared/clinic.views.ts`.
- `dto/booking.dto.ts`: request bodies and query parameters, validated with class-validator.

Still to come: cancel and reschedule, staff slot management (KAN-25), walk-ins (KAN-37), follow-ups (KAN-40).
