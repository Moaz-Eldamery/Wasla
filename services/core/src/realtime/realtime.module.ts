import { Module } from '@nestjs/common';
import { RealtimeService } from './realtime.service.js';

/** Live updates: listens to the outbox (EventsModule) and pushes to open screens. */
@Module({ providers: [RealtimeService] })
export class RealtimeModule {}
