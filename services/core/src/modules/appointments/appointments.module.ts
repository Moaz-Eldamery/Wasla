import { Module } from '@nestjs/common';
import { AppointmentsController } from './appointments.controller.js';
import { SymptomCheckerService } from './symptom-checker.service.js';
import { AppointmentsService } from './appointments.service.js';
import { CatalogController } from './catalog.controller.js';
import { FollowUpsController } from './follow-ups.controller.js';
import { FollowUpsService } from './follow-ups.service.js';
import { ScheduleController } from './schedule.controller.js';
import { ScheduleService } from './schedule.service.js';

@Module({
  controllers: [CatalogController, AppointmentsController, ScheduleController, FollowUpsController],
  providers: [AppointmentsService, ScheduleService, FollowUpsService, SymptomCheckerService],
  exports: [AppointmentsService, FollowUpsService],
})
export class AppointmentsModule {}
