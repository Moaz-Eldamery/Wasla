import { Body, Controller, Get, Header, Param, Put } from '@nestjs/common';
import { IdPipe } from '../../shared/api-error.js';
import { CurrentCaller, type Caller } from '../../shared/caller.js';
import { Roles } from '../../shared/roles.guard.js';
import { FollowUpDto } from './dto/follow-up.dto.js';
import { FollowUpsService } from './follow-ups.service.js';

/** Doctor-owned follow-up requests and the patient's private pending list. */
@Controller()
export class FollowUpsController {
  constructor(private readonly followUps: FollowUpsService) {}

  @Get('me/follow-ups')
  @Header('Cache-Control', 'private, no-store')
  @Roles('PATIENT')
  listMine(@CurrentCaller() caller: Caller) {
    return this.followUps.listMine(caller);
  }

  @Get('appointments/:appointmentId/follow-up')
  @Roles('DOCTOR')
  get(
    @CurrentCaller() caller: Caller,
    @Param('appointmentId', IdPipe) appointmentId: string,
  ) {
    return this.followUps.get(caller, appointmentId);
  }

  @Put('appointments/:appointmentId/follow-up')
  @Roles('DOCTOR')
  request(
    @CurrentCaller() caller: Caller,
    @Param('appointmentId', IdPipe) appointmentId: string,
    @Body() body: FollowUpDto,
  ) {
    return this.followUps.request(caller, appointmentId, body);
  }
}
