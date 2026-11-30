import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { IdPipe } from '../../shared/api-error.js';
import { CurrentCaller, type Caller } from '../../shared/caller.js';
import { Roles } from '../../shared/roles.guard.js';
import { CreateSlotsDto, ScheduleQuery, SlotReasonDto } from './dto/schedule.dto.js';
import { ScheduleService } from './schedule.service.js';

/** Doctor schedules (KAN-25, KAN-28): receptionists of the clinic only. */
@Controller()
export class ScheduleController {
  constructor(private readonly schedule: ScheduleService) {}

  @Get('clinics/:clinicId/slots')
  @Roles('RECEPTIONIST')
  list(
    @CurrentCaller() caller: Caller,
    @Param('clinicId', IdPipe) clinicId: string,
    @Query() query: ScheduleQuery,
  ) {
    return this.schedule.list(caller, clinicId, query);
  }

  @Post('clinics/:clinicId/slots')
  @Roles('RECEPTIONIST')
  create(
    @CurrentCaller() caller: Caller,
    @Param('clinicId', IdPipe) clinicId: string,
    @Body() body: CreateSlotsDto,
  ) {
    return this.schedule.create(caller, clinicId, body);
  }

  @Post('slots/:slotId/block')
  @HttpCode(200)
  @Roles('RECEPTIONIST')
  block(
    @CurrentCaller() caller: Caller,
    @Param('slotId', IdPipe) slotId: string,
    @Body() body: SlotReasonDto,
  ) {
    return this.schedule.block(caller, slotId, body.reason);
  }

  @Post('slots/:slotId/unblock')
  @HttpCode(200)
  @Roles('RECEPTIONIST')
  unblock(@CurrentCaller() caller: Caller, @Param('slotId', IdPipe) slotId: string) {
    return this.schedule.unblock(caller, slotId);
  }

  @Post('slots/:slotId/cancel')
  @HttpCode(200)
  @Roles('RECEPTIONIST')
  cancel(
    @CurrentCaller() caller: Caller,
    @Param('slotId', IdPipe) slotId: string,
    @Body() body: SlotReasonDto,
  ) {
    return this.schedule.cancel(caller, slotId, body.reason);
  }
}
