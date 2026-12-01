import { Module } from '@nestjs/common';
import { ClinicalModule } from '../clinical-care/clinical.module.js';
import { AdminController } from './admin.controller.js';
import { AuditLogService } from './audit-log.service.js';
import { ChatbotService } from './chatbot.service.js';
import { HospitalSetupService } from './hospital-setup.service.js';
import { StatisticsService } from './statistics.service.js';

@Module({
  // IClinical's approvals service, for the admin's approval queue (KAN-59).
  imports: [ClinicalModule],
  controllers: [AdminController],
  providers: [HospitalSetupService, StatisticsService, AuditLogService, ChatbotService],
  exports: [HospitalSetupService, StatisticsService],
})
export class AdminReportingModule {}
