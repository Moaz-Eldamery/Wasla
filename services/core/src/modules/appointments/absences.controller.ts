import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { IdPipe } from '../../shared/api-error.js';
import { CurrentCaller, type Caller } from '../../shared/caller.js';
import { Roles } from '../../shared/roles.guard.js';
import { AbsencesService } from './absences.service.js';
import { AbsenceDto, ReassignDto } from './dto/absence.dto.js';

/** A doctor away (KAN-54), for receptionists of the clinic. */
@Controller()
export class AbsencesController {
  constructor(private readonly absences: AbsencesService) {}

  @Get('clinics/:clinicId/absences')
  @Roles('RECEPTIONIST')
  forClinic(@CurrentCaller() caller: Caller, @Param('clinicId', IdPipe) clinicId: string) {
    return this.absences.forClinic(caller, clinicId);
  }

  @Post('clinics/:clinicId/absences')
  @Roles('RECEPTIONIST')
  markAway(@CurrentCaller() caller: Caller, @Param('clinicId', IdPipe) clinicId: string, @Body() body: AbsenceDto) {
    return this.absences.markAway(caller, clinicId, body);
  }

  @Post('appointments/:appointmentId/reassign')
  @Roles('RECEPTIONIST')
  @HttpCode(200)
  reassign(@CurrentCaller() caller: Caller, @Param('appointmentId', IdPipe) appointmentId: string, @Body() body: ReassignDto) {
    return this.absences.reassign(caller, appointmentId, body);
  }
}
