import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { clientIp } from '../audit.service.js';
import {
  ConfirmPhoneChangeDto,
  RecoveryPhoneDto,
} from '../authentication/dto/recovery.dto.js';
import {
  CurrentPatient,
  PatientGuard,
  type PatientSession,
} from './patient.guard.js';
import { UpdatePatientProfileDto } from './dto/profile.dto.js';
import { PatientProfileService } from './profile.service.js';

@Controller('me')
@UseGuards(PatientGuard)
export class PatientProfileController {
  constructor(private readonly profiles: PatientProfileService) {}

  @Get('profile')
  @Header('Cache-Control', 'private, no-store')
  get(@CurrentPatient() patient: PatientSession, @Req() req: Request) {
    return this.profiles.get(patient, clientIp(req));
  }

  @Put('profile')
  @Header('Cache-Control', 'private, no-store')
  update(
    @CurrentPatient() patient: PatientSession,
    @Body() body: UpdatePatientProfileDto,
    @Req() req: Request,
  ) {
    return this.profiles.update(patient, body, clientIp(req));
  }

  @Post('phone-change/request')
  @HttpCode(202)
  @Header('Cache-Control', 'private, no-store')
  requestPhone(
    @CurrentPatient() patient: PatientSession,
    @Body() body: RecoveryPhoneDto,
    @Req() req: Request,
  ) {
    return this.profiles.requestPhone(patient, body.phone, clientIp(req));
  }

  @Post('phone-change/confirm')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  confirmPhone(
    @CurrentPatient() patient: PatientSession,
    @Body() body: ConfirmPhoneChangeDto,
    @Req() req: Request,
  ) {
    return this.profiles.confirmPhone(patient, body, clientIp(req));
  }
}
