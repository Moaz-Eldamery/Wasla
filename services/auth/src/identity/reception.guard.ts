import {
  type CanActivate,
  createParamDecorator,
  type ExecutionContext,
  Injectable,
} from '@nestjs/common';
import type { Request } from 'express';
import { clientIp } from '../audit.service.js';
import { bearerToken, type SessionUser } from '../authentication/session.service.js';
import { StaffService } from './staff.service.js';

type RequestWithReceptionist = Request & { receptionist?: SessionUser };

/**
 * Lets only a signed-in receptionist through, the same way `AdminGuard` does
 * for admins: /auth/* skips the gateway's auth check, so these routes check
 * the session themselves, before validation.
 */
@Injectable()
export class ReceptionistGuard implements CanActivate {
  constructor(private readonly staff: StaffService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<RequestWithReceptionist>();
    req.receptionist = await this.staff.requireRole(bearerToken(req), 'RECEPTIONIST', req.path, clientIp(req));
    return true;
  }
}

/** The receptionist `ReceptionistGuard` let through. */
export const CurrentReceptionist = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): SessionUser =>
    ctx.switchToHttp().getRequest<RequestWithReceptionist>().receptionist!,
);
