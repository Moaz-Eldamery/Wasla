import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { IdPipe } from '../../shared/api-error.js';
import { CurrentCaller, type Caller } from '../../shared/caller.js';
import { Roles } from '../../shared/roles.guard.js';
import { AppointmentsService } from './appointments.service.js';
import {
  DepartmentsQuery,
  FreeSlotsQuery,
  SymptomCheckDto,
} from './dto/booking.dto.js';
import { SymptomCheckerService } from './symptom-checker.service.js';

/** Browsing before booking: departments → doctors → free slots, and the symptom checker. */
@Controller()
export class CatalogController {
  constructor(
    private readonly appointments: AppointmentsService,
    private readonly symptomChecker: SymptomCheckerService,
  ) {}

  @Post('assistant/symptom-check')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  @Roles('PATIENT')
  checkSymptoms(
    @CurrentCaller() caller: Caller,
    @Body() body: SymptomCheckDto,
  ) {
    return this.symptomChecker.check(
      body.symptoms,
      body.history ?? [],
      new Date(),
      caller,
    );
  }

  @Get('departments')
  @Roles('PATIENT', 'RECEPTIONIST', 'DOCTOR', 'LAB', 'ADMIN')
  listDepartments(@Query() query: DepartmentsQuery) {
    return this.appointments.listDepartments(query.kind);
  }

  @Get('departments/:departmentId/doctors')
  @Roles('PATIENT', 'RECEPTIONIST', 'ADMIN')
  listDoctors(@Param('departmentId', IdPipe) departmentId: string) {
    return this.appointments.listDepartmentDoctors(departmentId);
  }

  @Get('doctors/:doctorId/slots')
  @Roles('PATIENT', 'RECEPTIONIST')
  listFreeSlots(
    @Param('doctorId', IdPipe) doctorId: string,
    @Query() query: FreeSlotsQuery,
  ) {
    return this.appointments.listFreeSlots(doctorId, query.from, query.to);
  }
}
