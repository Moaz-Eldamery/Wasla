import { Module } from '@nestjs/common';
import { HospitalAssistantService } from './hospital-assistant.service.js';
import { HospitalToolsService } from './hospital-tools.service.js';
import { McpController } from './mcp.controller.js';

/**
 * Live hospital-data tools (read-only, no patient data), the assistant that
 * lets the AI use them, and the same tools over MCP. Used by the admin chatbot
 * (admin-reporting) and the patient assistant (appointments).
 */
@Module({
  controllers: [McpController],
  providers: [HospitalToolsService, HospitalAssistantService],
  exports: [HospitalToolsService, HospitalAssistantService],
})
export class HospitalToolsModule {}
