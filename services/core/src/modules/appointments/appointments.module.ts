import { Module } from '@nestjs/common';
import { AppointmentsController } from './appointments.controller.js';
import { AppointmentsService } from './appointments.service.js';
import { CatalogController } from './catalog.controller.js';
import { FollowUpsController } from './follow-ups.controller.js';
import { FollowUpsService } from './follow-ups.service.js';
import { ScheduleController } from './schedule.controller.js';
import { ScheduleService } from './schedule.service.js';
import { AppointmentChangesService } from './appointment-changes.service.js';
import { DependentAppointmentsController } from './dependent-appointments.controller.js';

@Module({
  controllers: [
    CatalogController,
    AppointmentsController,
    ScheduleController,
    FollowUpsController,
    DependentAppointmentsController,
  ],
  providers: [
    AppointmentsService,
    ScheduleService,
    FollowUpsService,
    AppointmentChangesService,
  ],
  exports: [AppointmentsService, FollowUpsService],
})
export class AppointmentsModule {}
