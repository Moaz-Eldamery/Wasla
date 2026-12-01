import { Module } from '@nestjs/common';
import { ClinicalModule } from '../clinical-care/clinical.module.js';
import { HospitalToolsModule } from '../hospital-tools/hospital-tools.module.js';
import { AdminController } from './admin.controller.js';
import { AuditLogService } from './audit-log.service.js';
import { ChatbotService } from './chatbot.service.js';
import { HospitalSetupService } from './hospital-setup.service.js';
import { KnowledgeBaseController } from './knowledge-base.controller.js';
import { KnowledgeBaseService } from './knowledge-base.service.js';
import { StatisticsService } from './statistics.service.js';

@Module({
  // IClinical's approvals service, for the admin's approval queue (KAN-59).
  // Live hospital-data tools for the chatbot.
  imports: [ClinicalModule, HospitalToolsModule],
  controllers: [AdminController, KnowledgeBaseController],
  providers: [HospitalSetupService, StatisticsService, AuditLogService, ChatbotService, KnowledgeBaseService],
  exports: [HospitalSetupService, StatisticsService],
})
export class AdminReportingModule {}
