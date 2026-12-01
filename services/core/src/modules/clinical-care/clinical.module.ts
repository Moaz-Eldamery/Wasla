import { Module } from '@nestjs/common';
import { AppointmentsModule } from '../appointments/appointments.module.js';
import { ApprovalsController } from './approvals.controller.js';
import { ApprovalsService } from './approvals.service.js';
import { ClinicalController } from './clinical.controller.js';
import { ClinicalService } from './clinical.service.js';
import { ResultExplanationsController } from './result-explanations.controller.js';
import { ResultExplanationsService } from './result-explanations.service.js';
import { DocumentsController } from './documents.controller.js';
import { DocumentsService } from './documents.service.js';
import { DoctorToDoController } from './doctor-todo.controller.js';
import { DoctorToDoService } from './doctor-todo.service.js';
import { VisitNotesController } from './visit-notes.controller.js';
import { VisitNotesService } from './visit-notes.service.js';
import { NotificationsModule } from '../notifications/notifications.module.js';

@Module({
  imports: [AppointmentsModule, NotificationsModule],
  controllers: [ClinicalController, VisitNotesController, DoctorToDoController, DocumentsController, ApprovalsController, ResultExplanationsController],
  providers: [ClinicalService, VisitNotesService, DoctorToDoService, DocumentsService, ApprovalsService, ResultExplanationsService],
  exports: [ClinicalService, VisitNotesService, ApprovalsService],
})
export class ClinicalModule {}
