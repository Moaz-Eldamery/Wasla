# Queue & check-in module (IQueue)

Check-in, call next, visit status, queue position, no-shows, the wait estimate.

**Rule:** Other modules use this one only through its public service. Only the allowed status changes in `business.md` go through.

## Files

- `queue.module.ts`: the module. Exports `QueueService` (IQueue). Imports the appointments module for `AppointmentsService.view()`.
- `queue.service.ts`: check-in (BOOKED → CHECKED_IN), call next (CHECKED_IN → IN_CONSULTATION), complete (IN_CONSULTATION → COMPLETED), the clinic queue board and a patient's people-ahead count with the wait estimate (KAN-26: people ahead × the doctor's average visit length over 30 days, 15 minutes with fewer than 5 visits; KAN-47: the learned model's estimate instead when one passed its gate and the AI service answers within 800 ms, through the shared AI client), no-shows (CHECKED_IN → NO_SHOW with a reason, KAN-26; frees a follow-up or referral booked into the visit), moving a waiting patient to the front of their doctor's line with a reason (KAN-55: the line is ordered moved-up first, latest move first, then by check-in), walk-ins (books through `AppointmentsService.bookWalkIn()`, then gives the ticket's place in line), with the record-owner checks. A status only changes if it is still the expected one, so simultaneous changes can't both go through; call next also holds a per-doctor lock. Test: `queue.service.spec.ts`.
- `queue.controller.ts`: `POST /appointments/{id}/check-in`, `/appointments/{id}/no-show` (KAN-26), `/appointments/{id}/move-up` (KAN-55), `/clinics/{id}/walk-ins` (KAN-42), `/doctors/me/queue/call-next`, `/appointments/{id}/complete`, `GET /clinics/{id}/queue`, `/appointments/{id}/queue-position`.
- `queue.views.ts`: the queue response shapes from the contract (including the walk-in ticket), and the Prisma select that loads a queue item.
- `dto/queue.dto.ts`: the call-next, walk-in and reason (no-show, move up) request bodies, validated with class-validator.

Check-in updates require both the expected BOOKED status and the original slot ID. A concurrent patient reschedule therefore cannot check a visit into another clinic/day using permissions and timing read from its old slot (KAN-25).

Walk-in tickets use the queue position query's ordering, including patients moved to the front and the appointment-ID tie-breaker for equal check-in times (KAN-37). The ticket contains the position when issued; subsequent queue changes can alter it. Real-database regressions live in `test/walk-in.e2e-spec.ts`.

KAN-38 uses the public NotificationsService to refresh near-turn alerts transactionally after status transitions and priority moves. Only CHECKED_IN patients with at most two people ahead receive the alert, once per appointment.
