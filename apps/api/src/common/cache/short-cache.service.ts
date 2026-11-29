/**
 * Short-lived, per-driver cache for the hot driver reads (GUIDELINES §5, A4).
 *
 * Safety rules:
 * - keys are built from the authenticated scope only (tenant + carrier + driver), never from the
 *   request body/query, so a driver can never receive another driver's cached payload;
 * - TTL is ≤ 2 s and queue writes delete the affected keys immediately after commit;
 * - Redis failures are fail-open (an uncached read), and a failed delete only costs one TTL;
 * - the cache never decides anything: windows, quotas and availability are enforced on the write
 *   path with the server clock, so a stale read can only delay *display*, not grant a reservation.
 */
import { Injectable } from '@nestjs/common';
import type { QueueSseEvent } from '@cb/shared';
import { RedisService } from '../redis/redis.service';

/** Cache lifetime; the driver UI polls every 4–5 s, so this only absorbs bursts. */
export const SHORT_CACHE_MS = 1_500;

export interface CacheScope {
  tenantId: string;
  carrierId: string | null;
  driverId: string;
}

/** Cache "kind" names, used both for keys and for targeted invalidation. */
export type CacheKind = 'loads' | 'halls' | 'bulk';

export function scopedKey(kind: CacheKind, scope: CacheScope, suffix = ''): string {
  const base = `cb:cc:${scope.tenantId}:${scope.carrierId ?? '-'}:${scope.driverId}:${kind}`;
  return suffix ? `${base}:${suffix}` : base;
}

/** Load-list keys are also filter-dependent; the invalidation set is the prefix. */
const ALL_KINDS: CacheKind[] = ['loads', 'halls', 'bulk'];

@Injectable()
export class ShortCacheService {
  constructor(private readonly redis: RedisService) {}

  async get<T>(kind: CacheKind, scope: CacheScope, suffix = ''): Promise<T | null> {
    try {
      const raw = await this.redis.client.get(scopedKey(kind, scope, suffix));
      return raw ? (JSON.parse(raw) as T) : null;
    } catch {
      return null;
    }
  }

  async set<T>(kind: CacheKind, scope: CacheScope, value: T, suffix = ''): Promise<void> {
    try {
      await this.redis.client.set(scopedKey(kind, scope, suffix), JSON.stringify(value), 'PX', SHORT_CACHE_MS);
    } catch {
      // Best-effort: the request already has its answer.
    }
  }

  /** Deletes every cached view of one driver (all kinds, all filters). */
  async invalidateDriver(scope: CacheScope): Promise<void> {
    try {
      const prefix = `cb:cc:${scope.tenantId}:${scope.carrierId ?? '-'}:${scope.driverId}:`;
      const keys = await this.redis.client.keys(`${prefix}*`);
      if (keys.length) await this.redis.client.del(...keys);
    } catch {
      // A missed delete only costs one TTL of staleness.
    }
  }

  /**
   * Invalidate after a committed queue event. `unit.*`/`window.*` change what every driver of that
   * carrier may see, so the carrier's cached driver views are dropped (SCAN keeps it bounded).
   * Redis PUBLISH already fans the event out to connected clients, which refetch on their own.
   */
  async invalidateEvent(event: Pick<QueueSseEvent, 'tenantId' | 'carrierId' | 'type'>): Promise<void> {
    if (!event.carrierId) return;
    try {
      const prefix = `cb:cc:${event.tenantId}:${event.carrierId}:`;
      let cursor = '0';
      do {
        const [next, keys] = await this.redis.client.scan(cursor, 'MATCH', `${prefix}*`, 'COUNT', 200);
        cursor = next;
        if (keys.length) await this.redis.client.del(...keys);
      } while (cursor !== '0');
    } catch {
      // See above: TTL bounds the damage.
    }
  }

  /** Number of cached entries for a scope (diagnostics/tests). */
  async size(scope: CacheScope): Promise<number> {
    const prefix = `cb:cc:${scope.tenantId}:${scope.carrierId ?? '-'}:${scope.driverId}:`;
    const keys = await this.redis.client.keys(`${prefix}*`);
    return keys.length;
  }

  /** All kinds (kept for documentation/tests). */
  static readonly kinds = ALL_KINDS;
}
