import { Controller, Get, Req, Res } from '@nestjs/common';
import type { Response } from 'express';
import type { QueueSseEvent, Role } from '@cb/shared';
import { CurrentUser, type AuthUser } from '../../common/auth/auth.decorators';
import { PrismaService } from '../../common/prisma/prisma.service';
import { RedisService } from '../../common/redis/redis.service';
import { QUEUE_EVENT_CHANNEL } from './realtime.publisher';

const HEARTBEAT_MS = 25_000;

/** Who is listening on one SSE connection (resolved once per connection). */
export interface QueueEventAudience {
  userId: string;
  role: Role;
  /** Null for factory operators (tenant-wide) and for drivers without a carrier. */
  carrierId: string | null;
}

/**
 * Carrier-scoped events (`window.changed`: bulk group title/counts) must not reach other carriers
 * (Q-P3-8/F-01). User-targeted notifications go only to their user; unscoped events stay tenant-wide.
 */
export function shouldDeliverQueueEvent(event: QueueSseEvent, audience: QueueEventAudience): boolean {
  if (event.userId) return event.userId === audience.userId;
  if (!event.carrierId) return true;
  if (audience.role === 'FACTORY_OPERATOR') return true;
  return audience.carrierId !== null && event.carrierId === audience.carrierId;
}

/**
 * GET /api/events — Server-Sent Events stream (cookie auth). Each connection subscribes to the
 * Redis channel on its own duplicated connection and re-emits only events of its tenant, its
 * carrier (where scoped) and its user (SPEC §4 Realtime, F-01).
 */
@Controller()
export class RealtimeController {
  constructor(
    private readonly redis: RedisService,
    private readonly prisma: PrismaService,
  ) {}

  @Get('events')
  async events(
    @CurrentUser() user: AuthUser,
    @Req() req: { on: (e: string, cb: () => void) => void; socket?: unknown },
    @Res() res: Response,
  ): Promise<void> {
    const audience = await this.audienceOf(user);
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    res.write(': connected\n\n');
    const sub = this.redis.client.duplicate();
    const heartbeat = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        cleanup();
      }
    }, HEARTBEAT_MS);
    heartbeat.unref?.();

    let closed = false;
    const cleanup = (): void => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      try {
        sub.disconnect();
      } catch {
        // ignore
      }
    };

    sub.on('message', (_channel: string, message: string) => {
      let event: QueueSseEvent;
      try {
        event = JSON.parse(message) as QueueSseEvent;
      } catch {
        return;
      }
      if (event.tenantId !== user.tenantId) return;
      if (!shouldDeliverQueueEvent(event, audience)) return;
      try {
        res.write(`event: ${event.type}\ndata: ${message}\n\n`);
      } catch {
        cleanup();
      }
    });
    sub.subscribe(QUEUE_EVENT_CHANNEL).catch(cleanup);

    req.on('close', cleanup);
    res.on('close', cleanup);
    res.on('finish', cleanup);
  }

  /** Resolve the carrier filter once per connection (drivers carry their carrier only in the DB). */
  private async audienceOf(user: AuthUser): Promise<QueueEventAudience> {
    if (user.role === 'FACTORY_OPERATOR') return { userId: user.id, role: user.role, carrierId: null };
    if (user.role === 'CARRIER_OPERATOR') {
      return { userId: user.id, role: user.role, carrierId: user.carrierId ?? null };
    }
    const driver = await this.prisma.driver.findUnique({
      where: { userId: user.id },
      select: { carrierId: true },
    });
    return { userId: user.id, role: user.role, carrierId: driver?.carrierId ?? null };
  }
}
