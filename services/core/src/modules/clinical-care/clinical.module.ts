import { Module } from '@nestjs/common';
import { AppointmentsModule } from '../appointments/appointments.module.js';
import { ClinicalController } from './clinical.controller.js';
import { ClinicalService } from './clinical.service.js';
import { DoctorToDoController } from './doctor-todo.controller.js';
import { DoctorToDoService } from './doctor-todo.service.js';
import { VisitNotesController } from './visit-notes.controller.js';
import { VisitNotesService } from './visit-notes.service.js';

@Module({
  imports: [AppointmentsModule],
  controllers: [ClinicalController, VisitNotesController, DoctorToDoController],
  providers: [ClinicalService, VisitNotesService, DoctorToDoService],
  exports: [ClinicalService, VisitNotesService],
})
export class ClinicalModule {}
