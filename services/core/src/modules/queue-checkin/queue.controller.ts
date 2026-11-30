import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { IdPipe } from '../../shared/api-error.js';
import { CurrentCaller, type Caller } from '../../shared/caller.js';
import { Roles } from '../../shared/roles.guard.js';
import { CallNextDto, ReasonDto, WalkInDto } from './dto/queue.dto.js';
import { QueueService } from './queue.service.js';

/** Check-in, calling the next patient, finishing the visit, and the queue. */
@Controller()
export class QueueController {
  constructor(private readonly queue: QueueService) {}

  @Post('appointments/:appointmentId/check-in')
  @HttpCode(200)
  @Roles('RECEPTIONIST')
  checkIn(
    @CurrentCaller() caller: Caller,
    @Param('appointmentId', IdPipe) appointmentId: string,
  ) {
    return this.queue.checkIn(caller, appointmentId);
  }

  /** A checked-in patient who didn't come when called (KAN-26). */
  @Post('appointments/:appointmentId/no-show')
  @HttpCode(200)
  @Roles('RECEPTIONIST')
  markNoShow(
    @CurrentCaller() caller: Caller,
    @Param('appointmentId', IdPipe) appointmentId: string,
    @Body() body: ReasonDto,
  ) {
    return this.queue.markNoShow(caller, appointmentId, body.reason);
  }

  /** To the front of their doctor's line, with a reason (KAN-55). */
  @Post('appointments/:appointmentId/move-up')
  @HttpCode(200)
  @Roles('RECEPTIONIST')
  moveToFront(
    @CurrentCaller() caller: Caller,
    @Param('appointmentId', IdPipe) appointmentId: string,
    @Body() body: ReasonDto,
  ) {
    return this.queue.moveToFront(caller, appointmentId, body.reason);
  }

  /** 201 with the ticket: booked and checked in at once. */
  @Post('clinics/:clinicId/walk-ins')
  @Roles('RECEPTIONIST')
  walkIn(
    @CurrentCaller() caller: Caller,
    @Param('clinicId', IdPipe) clinicId: string,
    @Body() body: WalkInDto,
  ) {
    return this.queue.walkIn(caller, clinicId, body);
  }

  @Get('clinics/:clinicId/queue')
  @Roles('RECEPTIONIST', 'DOCTOR')
  getClinicQueue(
    @CurrentCaller() caller: Caller,
    @Param('clinicId', IdPipe) clinicId: string,
  ) {
    return this.queue.getClinicQueue(caller, clinicId);
  }

  @Post('doctors/me/queue/call-next')
  @HttpCode(200)
  @Roles('DOCTOR')
  callNext(@CurrentCaller() caller: Caller, @Body() body: CallNextDto) {
    return this.queue.callNext(caller, body.clinicId);
  }

  @Post('appointments/:appointmentId/complete')
  @HttpCode(200)
  @Roles('DOCTOR')
  complete(
    @CurrentCaller() caller: Caller,
    @Param('appointmentId', IdPipe) appointmentId: string,
  ) {
    return this.queue.complete(caller, appointmentId);
  }

  @Get('appointments/:appointmentId/queue-position')
  @Roles('PATIENT')
  getPosition(
    @CurrentCaller() caller: Caller,
    @Param('appointmentId', IdPipe) appointmentId: string,
  ) {
    return this.queue.getPosition(caller, appointmentId);
  }
}
