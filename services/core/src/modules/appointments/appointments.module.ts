import { Module } from '@nestjs/common';
import { HospitalToolsModule } from '../hospital-tools/hospital-tools.module.js';
import { AbsencesController } from './absences.controller.js';
import { AbsencesService } from './absences.service.js';
import { AppointmentsController } from './appointments.controller.js';
import { SymptomCheckerService } from './symptom-checker.service.js';
import { AppointmentsService } from './appointments.service.js';
import { CatalogController } from './catalog.controller.js';
import { FollowUpsController } from './follow-ups.controller.js';
import { FollowUpsService } from './follow-ups.service.js';
import { ReferralsController } from './referrals.controller.js';
import { ReferralsService } from './referrals.service.js';
import { SeriesController } from './series.controller.js';
import { SeriesService } from './series.service.js';
import { ScheduleController } from './schedule.controller.js';
import { ScheduleService } from './schedule.service.js';
import { AppointmentChangesService } from './appointment-changes.service.js';
import { DependentAppointmentsController } from './dependent-appointments.controller.js';
import { NotificationsModule } from '../notifications/notifications.module.js';

@Module({
  // The patient assistant answers hospital questions with the live-data tools.
  imports: [HospitalToolsModule, NotificationsModule],
  controllers: [
    CatalogController,
    AppointmentsController,
    ScheduleController,
    FollowUpsController,
    ReferralsController,
    SeriesController,
    AbsencesController,
    DependentAppointmentsController,
  ],
  providers: [
    AppointmentsService,
    ScheduleService,
    FollowUpsService,
    ReferralsService,
    SeriesService,
    AbsencesService,
    SymptomCheckerService,
    AppointmentChangesService,
  ],
  exports: [AppointmentsService, FollowUpsService],
})
export class AppointmentsModule {}
