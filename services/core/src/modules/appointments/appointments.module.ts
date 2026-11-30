import { Module } from '@nestjs/common';
import { AppointmentsController } from './appointments.controller.js';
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

@Module({
  controllers: [CatalogController, AppointmentsController, ScheduleController, FollowUpsController, ReferralsController, SeriesController],
  providers: [AppointmentsService, ScheduleService, FollowUpsService, ReferralsService, SeriesService],
  exports: [AppointmentsService, FollowUpsService],
})
export class AppointmentsModule {}
