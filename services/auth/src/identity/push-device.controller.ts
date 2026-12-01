import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Put,
  UseGuards,
} from '@nestjs/common';
import { IsIn, IsString, Matches, MaxLength } from 'class-validator';
import {
  CurrentPatient,
  PatientGuard,
  type PatientSession,
} from './patient.guard.js';
import { PushDeviceService } from './push-device.service.js';

class PushDeviceDto {
  @IsString()
  @MaxLength(256)
  @Matches(/^(ExponentPushToken|ExpoPushToken)\[[A-Za-z0-9_-]+\]$/)
  token: string;
  @IsIn(['ar', 'en'])
  language: 'ar' | 'en';
}

@Controller('me/push-device')
@UseGuards(PatientGuard)
export class PushDeviceController {
  constructor(private readonly devices: PushDeviceService) {}
  @Get()
  @Header('Cache-Control', 'private, no-store')
  status(@CurrentPatient() patient: PatientSession) {
    return this.devices.execute(patient);
  }
  @Put()
  @Header('Cache-Control', 'private, no-store')
  register(
    @CurrentPatient() patient: PatientSession,
    @Body() body: PushDeviceDto,
  ) {
    return this.devices.execute(patient, body);
  }
  @Delete()
  @Header('Cache-Control', 'private, no-store')
  remove(@CurrentPatient() patient: PatientSession) {
    return this.devices.execute(patient, null);
  }
}
