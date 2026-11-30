import { Body, Controller, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { clientIp } from '../audit.service.js';
import type { SessionUser } from '../authentication/session.service.js';
import { WalkInPatientDto } from './dto/walk-in.dto.js';
import { IdentityService } from './identity.service.js';
import { CurrentReceptionist, ReceptionistGuard } from './reception.guard.js';

/** Registering a patient at the desk (KAN-37, KAN-42), for receptionists only. */
@Controller('walk-in-patients')
@UseGuards(ReceptionistGuard)
export class WalkInController {
  constructor(private readonly identity: IdentityService) {}

  /** 201 when the account was created; 200 when this phone already belongs to a patient. */
  @Post()
  async register(
    @CurrentReceptionist() receptionist: SessionUser,
    @Body() body: WalkInPatientDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.identity.registerWalkIn(receptionist, body.name, body.phone, clientIp(req));
    res.status(result.existing ? 200 : 201);
    return result;
  }
}
