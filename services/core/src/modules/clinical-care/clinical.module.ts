import { Module } from '@nestjs/common';
import { AppointmentsModule } from '../appointments/appointments.module.js';
import { ClinicalController } from './clinical.controller.js';
import { ClinicalService } from './clinical.service.js';
import { DocumentsController } from './documents.controller.js';
import { DocumentsService } from './documents.service.js';
import { DoctorToDoController } from './doctor-todo.controller.js';
import { DoctorToDoService } from './doctor-todo.service.js';
import { VisitNotesController } from './visit-notes.controller.js';
import { VisitNotesService } from './visit-notes.service.js';

@Module({
  imports: [AppointmentsModule],
  controllers: [ClinicalController, VisitNotesController, DoctorToDoController, DocumentsController],
  providers: [ClinicalService, VisitNotesService, DoctorToDoService, DocumentsService],
  exports: [ClinicalService, VisitNotesService],
})
export class ClinicalModule {}
