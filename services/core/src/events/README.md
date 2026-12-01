# Events (outbox)

KAN-63: `BACKGROUND_WORKERS_ENABLED=false` prevents both timer startup and explicit poller ticks in a passive core. `outbox.poller.spec.ts` verifies that no transaction consumes events while passive. The HA core wrapper sets this flag from the persisted active-server selection; only one core consumes live events.

How modules publish events: the transactional outbox (`core.outbox_events`) and the poller that reads new rows and hands them to in-process handlers such as realtime.

**Rule:** An event is saved in the same transaction as the change it describes, with `publishEvent(tx, ...)`. Only IDs go in an event, never names or medical content.

## Files

- `outbox.ts`: the `LiveEvent` types (`appointment.changed`, `test.changed`, `slots.changed`, `notifications.changed` and `notification.changed`) and `publishEvent()`, which saves one in the caller's transaction.
- KAN-38 writes the durable inbox item in the feature transaction and emits `notifications.changed` with only the owning patient ID so the open inbox can reload. The singular `notification.changed` event is retained for KAN-45 compatibility.
- `outbox.poller.ts`: `OutboxPoller`. About every 500 ms it reads up to 100 new rows (`FOR UPDATE SKIP LOCKED`, so two core processes never take the same row), marks them published and hands each to the subscribed handlers. A failing handler is logged and skipped. Delivered rows are deleted after a day.
- `events.module.ts`: a global module that provides the poller.
- `outbox.poller.spec.ts`: publishing only IDs, delivering in order to every handler, carrying on past a failing handler, the clean-up, and a database outage.
