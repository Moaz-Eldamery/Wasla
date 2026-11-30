import { Module } from '@nestjs/common';
import { AppointmentsController } from './appointments.controller.js';
import { SymptomCheckerService } from './symptom-checker.service.js';
import { AppointmentsService } from './appointments.service.js';
import { CatalogController } from './catalog.controller.js';

@Module({
  controllers: [CatalogController, AppointmentsController],
  providers: [AppointmentsService, SymptomCheckerService],
  exports: [AppointmentsService],
})
export class AppointmentsModule {}
