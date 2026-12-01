# Realtime (live updates)

Socket.IO: pushes queue and visit-status changes to open screens (KAN-27). The messages are described in `contracts/events.md`.

**Rule:** Only listens to events (through `OutboxPoller.subscribe`). Modules never call this folder directly. Messages carry only IDs; screens ask the API again for the details.

## Files

- `realtime.service.ts`: the Socket.IO server at `/socket.io` on the core's own port, long-polling only. A connection without the gateway's `X-User-*` headers is closed. Patients join their own room; staff join the rooms of their assigned clinics. Each outbox event is sent as `changed` to the rooms `audience.ts` picks.
- `audience.ts`: who hears about an event: the clinics involved, the patient, and (for an appointment) the other patients waiting in that doctor's line, who are only told `queue.changed`.
- Inbox changes (KAN-38) go only to the owning patient's room as `notifications.changed`, without message contents, patient IDs or a staff audience.
- The singular `notification.changed` event is also accepted for KAN-45 compatibility; both notification event forms are scoped to the owning patient's room only.
- `realtime.module.ts`: the module.
- `realtime.service.spec.ts`: rooms for patients and staff, refusing a connection without identity, and who hears about each kind of event, including notification events delivered only to their patient owner.
