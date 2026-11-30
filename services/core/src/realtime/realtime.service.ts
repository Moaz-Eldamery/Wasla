import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import type { Server as HttpServer } from 'node:http';
import { Server, type Socket } from 'socket.io';
import { OutboxPoller } from '../events/outbox.poller.js';
import type { LiveEvent } from '../events/outbox.js';
import { AccountType } from '../generated/prisma/enums.js';
import { readCaller } from '../shared/caller.js';
import { PrismaService } from '../shared/prisma.service.js';
import { audienceOf, clinicRoom, patientRoom } from './audience.js';

/** The event every screen listens for. */
export const CHANGED = 'changed';

/**
 * The Socket.IO server at /socket.io on the core's own port (KAN-27).
 *
 * - **Who:** the connection goes through the gateway like any request, so
 *   forward-auth has already checked the session and set the X-User-*
 *   headers. Without them the socket is closed.
 * - **Transport:** long-polling only. A browser can't put the Authorization
 *   header on a WebSocket, and the token must never go in a URL.
 * - **Rooms:** a patient joins their own room; staff join the rooms of the
 *   clinics they're assigned to.
 * - **Messages:** only "changed" with IDs; the screen asks the API again.
 */
@Injectable()
export class RealtimeService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(RealtimeService.name);
  private io?: Server;

  constructor(
    private readonly adapterHost: HttpAdapterHost,
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxPoller,
  ) {}

  onApplicationBootstrap(): void {
    const httpServer = this.adapterHost.httpAdapter?.getHttpServer() as HttpServer | undefined;
    if (!httpServer) return;
    const origins = (process.env.CORS_ORIGINS ?? 'http://localhost:8081')
      .split(',')
      .map((o) => o.trim())
      .filter(Boolean);
    this.io = new Server(httpServer, {
      path: '/socket.io',
      transports: ['polling'],
      serveClient: false,
      cors: { origin: origins, allowedHeaders: ['Authorization'] },
    });
    this.io.on('connection', (socket) => void this.join(socket));
    this.outbox.subscribe((event) => this.deliver(event));
  }

  async onModuleDestroy(): Promise<void> {
    await this.io?.close();
  }

  /** Puts a new connection in its rooms, or closes it if it has no identity. */
  async join(socket: Socket): Promise<void> {
    const caller = readCaller(socket.handshake.headers);
    if (!caller) {
      socket.disconnect(true);
      return;
    }
    if (caller.type === AccountType.PATIENT) {
      await socket.join(patientRoom(caller.id));
      return;
    }
    const clinics = await this.prisma.staffClinic.findMany({
      where: { staffId: caller.id },
      select: { clinicId: true },
    });
    await socket.join(clinics.map((c) => clinicRoom(c.clinicId)));
  }

  async deliver(event: LiveEvent): Promise<void> {
    if (!this.io) return;
    for (const { room, payload } of await audienceOf(this.prisma, event)) {
      this.io.to(room).emit(CHANGED, payload);
    }
    this.logger.debug(`Delivered ${event.type}`);
  }
}
