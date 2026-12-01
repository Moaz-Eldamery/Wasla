import { Body, Controller, Get, Header, Post, UseGuards } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { IsString, Length } from 'class-validator';
import {
  CurrentPatient,
  PatientGuard,
  type PatientSession,
} from './patient.guard.js';
import { DependentsService } from './dependents.service.js';

class CreateDependentDto {
  @IsString()
  @Length(2, 100)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  name: string;
  @IsString()
  @Length(1, 100)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  relationship: string;
}
@Controller('me/dependents')
@UseGuards(PatientGuard)
export class DependentsController {
  constructor(private readonly dependents: DependentsService) {}
  @Get()
  @Header('Cache-Control', 'private, no-store')
  list(@CurrentPatient() patient: PatientSession) {
    return this.dependents.list(patient);
  }
  @Post()
  @Header('Cache-Control', 'private, no-store')
  create(
    @CurrentPatient() patient: PatientSession,
    @Body() body: CreateDependentDto,
  ) {
    return this.dependents.create(patient, body.name, body.relationship);
  }
}
