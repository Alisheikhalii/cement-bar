import { describe, expect, it, vi } from 'vitest';
import { BULK_REFRESH_MS, BulkRefreshService, bulkRefreshKey } from './bulk-refresh.service';

/** Minimal Redis stub: only `SET key v PX ms NX` is used by the service. */
function redisStub(behaviour: 'ok' | 'already' | 'down' = 'ok') {
  const seen = new Set<string>();
  return {
    seen,
    client: {
      set: vi.fn(async (key: string) => {
        if (behaviour === 'down') throw new Error('redis down');
        if (behaviour === 'already' || seen.has(key)) return null;
        seen.add(key);
        return 'OK';
      }),
    },
  };
}

function harness(opts: { redis?: ReturnType<typeof redisStub>; advance?: () => Promise<void>; now?: Date } = {}) {
  const redis = opts.redis ?? redisStub();
  const advanceImpl = opts.advance ?? (async () => []);
  const advance = vi.fn(advanceImpl);
  const publishAll = vi.fn(async () => undefined);
  const prisma = {
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<void>) =>
      fn({ hallDay: { findUnique: async () => ({ id: 'day-1', tenantId: 't1', hallId: 'hall-1' }) } }),
    ),
  };
  const engine = { advanceBulkTx: advance };
  const svc = new BulkRefreshService(
    prisma as never,
    { now: () => opts.now ?? new Date('2026-11-29T06:00:00Z') } as never,
    engine as never,
    { publishAll } as never,
    redis as never,
  );
  return { svc, redis, advance, publishAll, prisma };
}

/** Fixture ids shared by every case so the debounce key assertions stay readable. */
const CARRIER = 'c1';
const DAY = 'd1';
const HALL = 'h1';

describe('BulkRefreshService (A1 debounced lazy refresh)', () => {
  it('advances once and publishes the SSE events', async () => {
    const h = harness({ advance: async () => [{ type: 'window.changed' }] as never });
    await h.svc.refresh(CARRIER, DAY, HALL);
    expect(h.advance).toHaveBeenCalledTimes(1);
    expect(h.publishAll).toHaveBeenCalledTimes(1);
    expect(h.redis.seen.has(bulkRefreshKey(CARRIER, HALL))).toBe(true);
  });

  it('coalesces a burst of reads into one in-flight advance', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const h = harness({ advance: () => gate });
    const calls = Array.from({ length: 25 }, () => h.svc.refresh(CARRIER, DAY, HALL));
    release();
    await Promise.all(calls);
    expect(h.advance).toHaveBeenCalledTimes(1);
  });

  it('does nothing while another instance holds the debounce key', async () => {
    const h = harness({ redis: redisStub('already') });
    await h.svc.refresh(CARRIER, DAY, HALL);
    expect(h.advance).not.toHaveBeenCalled();
  });

  it('never throws when Redis is down, and still refreshes', async () => {
    // `down` + array-returning advance (publish is a no-op for an empty list).
    const h = harness({ redis: redisStub('down'), advance: async () => [{ type: 'unit.reserved' }] as never });
    await h.svc.refresh(CARRIER, DAY, HALL);
    expect(h.advance).toHaveBeenCalledTimes(1);
  });

  it('never throws when the advance itself fails (the read must still succeed)', async () => {
    const h = harness({
      advance: async () => {
        throw new Error('lock timeout');
      },
    });
    await expect(h.svc.refresh(CARRIER, DAY, HALL)).resolves.toBeUndefined();
    expect(h.publishAll).not.toHaveBeenCalled();
  });

  it('uses a short, explicit debounce window', () => {
    expect(BULK_REFRESH_MS).toBeGreaterThanOrEqual(1_000);
    expect(BULK_REFRESH_MS).toBeLessThanOrEqual(2_000); // driver UI polls every 4–5 s
  });
});
