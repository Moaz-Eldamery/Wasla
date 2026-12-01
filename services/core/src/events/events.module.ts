import { Global, Module } from '@nestjs/common';
import { OutboxPoller } from './outbox.poller.js';

/** The outbox poller. Modules publish with `publishEvent()` from `outbox.ts`. */
@Global()
@Module({
  providers: [OutboxPoller],
  exports: [OutboxPoller],
})
export class EventsModule {}
