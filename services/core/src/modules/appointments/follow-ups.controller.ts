import { Body, Controller, Get, Param, Put } from '@nestjs/common';
import { IdPipe } from '../../shared/api-error.js';
import { CurrentCaller, type Caller } from '../../shared/caller.js';
import { Roles } from '../../shared/roles.guard.js';
import { FollowUpDto } from './dto/follow-up.dto.js';
import { FollowUpsService } from './follow-ups.service.js';

/** A visit's follow-up request (KAN-43), for the visit's own doctor. */
@Controller('appointments/:appointmentId/follow-up')
export class FollowUpsController {
  constructor(private readonly followUps: FollowUpsService) {}

  @Get()
  @Roles('DOCTOR')
  get(@CurrentCaller() caller: Caller, @Param('appointmentId', IdPipe) appointmentId: string) {
    return this.followUps.get(caller, appointmentId);
  }

  @Put()
  @Roles('DOCTOR')
  request(
    @CurrentCaller() caller: Caller,
    @Param('appointmentId', IdPipe) appointmentId: string,
    @Body() body: FollowUpDto,
  ) {
    return this.followUps.request(caller, appointmentId, body);
  }
}
