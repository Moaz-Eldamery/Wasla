import { Module } from '@nestjs/common';
import { AuthenticationController } from './authentication.controller.js';
import { AuthenticationService } from './authentication.service.js';
import { OtpService } from './otp.service.js';
import { SessionService } from './session.service.js';
import { RecoveryController } from './recovery.controller.js';
import { RecoveryService } from './recovery.service.js';
import { RateLimitService } from './rate-limit.service.js';

@Module({
  controllers: [AuthenticationController, RecoveryController],
  providers: [
    AuthenticationService,
    OtpService,
    SessionService,
    RecoveryService,
    RateLimitService,
  ],
  exports: [OtpService, SessionService, RecoveryService, RateLimitService],
})
export class AuthenticationModule {}
