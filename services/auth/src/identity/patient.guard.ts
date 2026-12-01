import {
  Injectable,
  createParamDecorator,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import type { Request } from 'express';
import { forbidden, unauthenticated } from '../api-error.js';
import { AuditService, clientIp } from '../audit.service.js';
import {
  bearerToken,
  SessionService,
  type SessionUser,
} from '../authentication/session.service.js';

export interface PatientSession {
  user: SessionUser;
  token: string;
}
type PatientRequest = Request & { patient?: PatientSession };

/** /auth bypasses forward-auth; ignore all client-supplied identity headers. */
@Injectable()
export class PatientGuard implements CanActivate {
  constructor(
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<PatientRequest>();
    const token = bearerToken(req);
    const user = await this.sessions.validate(token);
    if (!user || !token) throw unauthenticated();
    if (user.type !== 'PATIENT') {
      await this.audit.record({
        actor: { id: user.id, type: user.type },
        action: 'access.forbidden',
        outcome: 'DENIED',
        ip: clientIp(req),
        details: { path: req.path },
      });
      throw forbidden();
    }
    req.patient = { user, token };
    return true;
  }
}

export const CurrentPatient = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): PatientSession =>
    ctx.switchToHttp().getRequest<PatientRequest>().patient!,
);
