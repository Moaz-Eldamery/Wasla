import { Body, Controller, Get, Header, Param, Post } from '@nestjs/common';
import { IdPipe } from '../../shared/api-error.js';
import { CurrentCaller, type Caller } from '../../shared/caller.js';
import { Roles } from '../../shared/roles.guard.js';
import { ApprovalRequestDto } from './approvals.dto.js';
import { ApprovalsService } from './approvals.service.js';

/** A visit's service approvals (KAN-59), for its own doctor. Admins decide under /admin/approvals. */
@Controller('appointments/:appointmentId/approvals')
export class ApprovalsController {
  constructor(private readonly approvals: ApprovalsService) {}

  @Get()
  @Roles('DOCTOR')
  @Header('Cache-Control', 'private, no-store')
  forVisit(@CurrentCaller() caller: Caller, @Param('appointmentId', IdPipe) appointmentId: string) {
    return this.approvals.forVisit(caller, appointmentId);
  }

  @Post()
  @Roles('DOCTOR')
  request(@CurrentCaller() caller: Caller, @Param('appointmentId', IdPipe) appointmentId: string, @Body() body: ApprovalRequestDto) {
    return this.approvals.request(caller, appointmentId, body);
  }
}
