import { Body, Controller, Header, HttpCode, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { clientIp } from '../audit.service.js';
import { RecoveryPhoneDto, ResetPasswordDto } from './dto/recovery.dto.js';
import { RecoveryService } from './recovery.service.js';

@Controller('password-reset')
export class RecoveryController {
  constructor(private readonly recovery: RecoveryService) {}

  @Post('request')
  @HttpCode(202)
  @Header('Cache-Control', 'private, no-store')
  request(@Body() body: RecoveryPhoneDto, @Req() req: Request) {
    return this.recovery.requestReset(body.phone, clientIp(req));
  }

  @Post('confirm')
  @HttpCode(204)
  @Header('Cache-Control', 'private, no-store')
  async confirm(
    @Body() body: ResetPasswordDto,
    @Req() req: Request,
  ): Promise<void> {
    await this.recovery.resetPassword(body, clientIp(req));
  }
}
