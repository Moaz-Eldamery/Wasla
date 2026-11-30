import { Module } from '@nestjs/common';
import { ClinicalController } from './clinical.controller.js';
import { ClinicalService } from './clinical.service.js';
import { ResultExplanationsController } from './result-explanations.controller.js';
import { ResultExplanationsService } from './result-explanations.service.js';
import { VisitNotesController } from './visit-notes.controller.js';
import { VisitNotesService } from './visit-notes.service.js';

@Module({
  controllers: [ClinicalController, VisitNotesController, ResultExplanationsController],
  providers: [ClinicalService, VisitNotesService, ResultExplanationsService],
  exports: [ClinicalService, VisitNotesService],
})
export class ClinicalModule {}
