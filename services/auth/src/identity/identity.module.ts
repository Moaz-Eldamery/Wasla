import { Module } from '@nestjs/common';
import { AuthenticationModule } from '../authentication/authentication.module.js';
import { AdminGuard } from './admin.guard.js';
import { IdentityController } from './identity.controller.js';
import { IdentityService } from './identity.service.js';
import { ReceptionistGuard } from './reception.guard.js';
import { StaffController } from './staff.controller.js';
import { StaffService } from './staff.service.js';
import { WalkInController } from './walk-in.controller.js';
import { PatientProfileController } from './profile.controller.js';
import { PatientProfileService } from './profile.service.js';
import { PatientGuard } from './patient.guard.js';
import { DependentsController } from './dependents.controller.js';
import { DependentsService } from './dependents.service.js';
import { PushDeviceController } from './push-device.controller.js';
import { PushDeviceService } from './push-device.service.js';

@Module({
  imports: [AuthenticationModule],
  controllers: [
    IdentityController,
    StaffController,
    WalkInController,
    PatientProfileController,
    DependentsController,
    PushDeviceController,
  ],
  providers: [
    IdentityService,
    StaffService,
    AdminGuard,
    ReceptionistGuard,
    PatientProfileService,
    PatientGuard,
    DependentsService,
    PushDeviceService,
  ],
})
export class IdentityModule {}
