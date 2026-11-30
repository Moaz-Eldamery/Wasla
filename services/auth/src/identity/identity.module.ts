import { Module } from '@nestjs/common';
import { AuthenticationModule } from '../authentication/authentication.module.js';
import { AdminGuard } from './admin.guard.js';
import { IdentityController } from './identity.controller.js';
import { IdentityService } from './identity.service.js';
import { ReceptionistGuard } from './reception.guard.js';
import { StaffController } from './staff.controller.js';
import { StaffService } from './staff.service.js';
import { WalkInController } from './walk-in.controller.js';

@Module({
  imports: [AuthenticationModule],
  controllers: [IdentityController, StaffController, WalkInController],
  providers: [IdentityService, StaffService, AdminGuard, ReceptionistGuard],
})
export class IdentityModule {}
