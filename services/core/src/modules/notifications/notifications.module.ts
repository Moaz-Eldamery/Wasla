import { Global, Module } from '@nestjs/common';
import { NotificationsController } from './notifications.controller.js';
import { NotificationsService } from './notifications.service.js';
import { ExpoPushService } from './expo-push.service.js';
import { PushWorker } from './push-worker.js';

@Global()
@Module({
  controllers: [NotificationsController],
  providers: [NotificationsService, ExpoPushService, PushWorker],
  exports: [NotificationsService],
})
export class NotificationsModule {}
