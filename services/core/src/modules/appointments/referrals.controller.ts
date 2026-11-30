import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { IdPipe } from '../../shared/api-error.js';
import { CurrentCaller, type Caller } from '../../shared/caller.js';
import { Roles } from '../../shared/roles.guard.js';
import { BookReferralDto, ReferralDto } from './dto/referral.dto.js';
import { ReferralsService } from './referrals.service.js';

/** Internal referrals (KAN-58): doctors refer, receptionists of the department book. */
@Controller()
export class ReferralsController {
  constructor(private readonly referrals: ReferralsService) {}

  @Post('appointments/:appointmentId/referrals')
  @Roles('DOCTOR')
  create(@CurrentCaller() caller: Caller, @Param('appointmentId', IdPipe) appointmentId: string, @Body() body: ReferralDto) {
    return this.referrals.create(caller, appointmentId, body);
  }

  @Get('appointments/:appointmentId/referrals')
  @Roles('DOCTOR')
  forVisit(@CurrentCaller() caller: Caller, @Param('appointmentId', IdPipe) appointmentId: string) {
    return this.referrals.forVisit(caller, appointmentId);
  }

  @Post('referrals/:referralId/cancel')
  @Roles('DOCTOR')
  @HttpCode(200)
  cancel(@CurrentCaller() caller: Caller, @Param('referralId', IdPipe) referralId: string) {
    return this.referrals.cancel(caller, referralId);
  }

  @Get('referrals')
  @Roles('RECEPTIONIST')
  pending(@CurrentCaller() caller: Caller) {
    return this.referrals.pendingForReceptionist(caller);
  }

  @Post('referrals/:referralId/book')
  @Roles('RECEPTIONIST')
  @HttpCode(201)
  book(@CurrentCaller() caller: Caller, @Param('referralId', IdPipe) referralId: string, @Body() body: BookReferralDto) {
    return this.referrals.book(caller, referralId, body);
  }
}
