/**
 * Bounded lazy refresh for the bulk rotation (DECISIONS P4-5 / A1).
 *
 * `GET /driver/loads` and `GET /driver/queue/halls` used to run `advanceBulkTx` on every request,
 * which put a per-carrier advisory lock in the read path. Now reads only *ask* for a refresh; the
 * work is serialised here and runs at most once per carrier/rotation per `REFRESH_MS`, so the
 * driver UI (which polls every 4–5 s) sees a window at most ~1–2 s late while read latency is
 * independent of the number of waiting drivers.
 *
 * Correctness is unchanged: the scheduler still ticks every 5 s, and the reservation endpoint
 * still advances inside its own transaction before reserving, so a driver can never reserve outside
 * their window even if this cache says otherwise.
 */
import { Injectable } from '@nestjs/common';
import type { QueueSseEvent } from '@cb/shared';
import { ClockService } from '../../common/clock/clock.service';
import { RedisService } from '../../common/redis/redis.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { RealtimePublisher } from '../realtime/realtime.publisher';
import { QueueEngineService } from './queue-engine.service';

/** Minimum gap between two lazy advances of one carrier rotation. */
export const BULK_REFRESH_MS = 1_500;
/** Redis key that debounces the lazy advance across API instances. */
export const bulkRefreshKey = (carrierId: string, hallId: string): string => `cb:bulk:r:${carrierId}:${hallId}`;

@Injectable()
export class BulkRefreshService {
  /** In-flight refresh per carrier: a burst of reads shares one advance. */
  private readonly inflight = new Map<string, Promise<void>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
    private readonly engine: QueueEngineService,
    private readonly publisher: RealtimePublisher,
    private readonly redis: RedisService,
  ) {}

  /**
   * Advances the carrier's rotation for a hall day at most once per `BULK_REFRESH_MS`.
   * Never throws: a refresh failure must not fail the read that asked for it.
   */
  async refresh(carrierId: string, hallDayId: string, hallId: string): Promise<void> {
    const key = `${carrierId}:${hallDayId}`;
    const existing = this.inflight.get(key);
    if (existing) return existing;
    const run = this.runGuarded(carrierId, hallDayId, hallId)
      .catch(() => undefined)
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, run);
    return run;
  }

  private async runGuarded(carrierId: string, hallDayId: string, hallId: string): Promise<void> {
    // Cross-process debounce (an api + worker may both see the same request burst).
    const key = bulkRefreshKey(carrierId, hallId);
    let acquired: string | null;
    try {
      acquired = await this.redis.client.set(key, '1', 'PX', BULK_REFRESH_MS, 'NX');
    } catch {
      // Redis down: the in-process `inflight` map still serialises this instance. Proceed rather than
      // silently stop advancing rotations (the DB advisory lock keeps it safe across instances).
      acquired = 'OK';
    }
    if (acquired === null) return; // another instance refreshed within the debounce window

    const events: QueueSseEvent[] = [];
    await this.prisma.$transaction(
      async (tx) => {
        const day = await tx.hallDay.findUnique({ where: { id: hallDayId } });
        if (!day) return;
        events.push(...(await this.engine.advanceBulkTx(tx, carrierId, day, this.clock.now())));
      },
      { maxWait: 2_000, timeout: 10_000 },
    );
    await this.publisher.publishAll(events);
  }
}
