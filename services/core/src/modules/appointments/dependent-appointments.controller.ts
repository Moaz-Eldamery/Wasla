import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  Post,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { IdPipe } from '../../shared/api-error.js';
import { CurrentCaller, type Caller } from '../../shared/caller.js';
import { Roles } from '../../shared/roles.guard.js';
import { AppointmentsService } from './appointments.service.js';
import { AppointmentChangesService } from './appointment-changes.service.js';
import { BookAppointmentDto } from './dto/booking.dto.js';

@Controller('dependents/:dependentId/appointments')
@Roles('PATIENT')
export class DependentAppointmentsController {
  constructor(
    private readonly appointments: AppointmentsService,
    private readonly changes: AppointmentChangesService,
  ) {}
  @Get()
  @Header('Cache-Control', 'private, no-store')
  list(
    @CurrentCaller() caller: Caller,
    @Param('dependentId', IdPipe) id: string,
  ) {
    return this.appointments.listForDependent(caller, id);
  }
  @Post()
  @Header('Cache-Control', 'private, no-store')
  async book(
    @CurrentCaller() caller: Caller,
    @Param('dependentId', IdPipe) id: string,
    @Body() body: BookAppointmentDto,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.appointments.bookForDependent(
      caller,
      id,
      body.slotId,
    );
    response.status(result.created ? 201 : 200);
    return result.appointment;
  }
  @Post(':appointmentId/cancel')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  cancel(
    @CurrentCaller() caller: Caller,
    @Param('dependentId', IdPipe) id: string,
    @Param('appointmentId', IdPipe) appointmentId: string,
  ) {
    return this.changes.cancelForDependent(caller, id, appointmentId);
  }
  @Post(':appointmentId/reschedule')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  reschedule(
    @CurrentCaller() caller: Caller,
    @Param('dependentId', IdPipe) id: string,
    @Param('appointmentId', IdPipe) appointmentId: string,
    @Body() body: BookAppointmentDto,
  ) {
    return this.changes.rescheduleForDependent(
      caller,
      id,
      appointmentId,
      body.slotId,
    );
  }
}
