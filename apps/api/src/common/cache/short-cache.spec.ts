import { describe, expect, it, vi } from 'vitest';
import { SHORT_CACHE_MS, ShortCacheService, scopedKey, type CacheScope } from './short-cache.service';

/** Small in-memory stand-in for the parts of ioredis the cache uses. */
function redisStub(opts: { down?: boolean } = {}) {
  const store = new Map<string, string>();
  const client = {
    get: vi.fn(async (k: string) => {
      if (opts.down) throw new Error('redis down');
      return store.get(k) ?? null;
    }),
    set: vi.fn(async (k: string, v: string) => {
      if (opts.down) throw new Error('redis down');
      store.set(k, v);
      return 'OK';
    }),
    keys: vi.fn(async (pattern: string) => {
      if (opts.down) throw new Error('redis down');
      const prefix = pattern.replace(/\*$/, '');
      return [...store.keys()].filter((k) => k.startsWith(prefix));
    }),
    del: vi.fn(async (...ks: string[]) => {
      for (const k of ks) store.delete(k);
      return ks.length;
    }),
    scan: vi.fn(async (_cursor: string, _kw: string, pattern: string) => {
      if (opts.down) throw new Error('redis down');
      const prefix = pattern.replace(/\*$/, '');
      return ['0', [...store.keys()].filter((k) => k.startsWith(prefix))] as [string, string[]];
    }),
  };
  return { store, client };
}

const scope = (over: Partial<CacheScope> = {}): CacheScope => ({
  tenantId: 't1',
  carrierId: 'c1',
  driverId: 'd1',
  ...over,
});

describe('ShortCacheService (A4)', () => {
  it('round-trips a value within the TTL', async () => {
    const { client } = redisStub();
    const cache = new ShortCacheService({ client } as never);
    await cache.set('loads', scope(), [{ id: 'a' }]);
    expect(await cache.get('loads', scope())).toEqual([{ id: 'a' }]);
  });

  it('keeps drivers, carriers and tenants fully separated', async () => {
    const { client } = redisStub();
    const cache = new ShortCacheService({ client } as never);
    await cache.set('loads', scope(), [{ owner: 'd1' }]);

    expect(await cache.get('loads', scope({ driverId: 'd2' }))).toBeNull();
    expect(await cache.get('loads', scope({ carrierId: 'c2' }))).toBeNull();
    expect(await cache.get('loads', scope({ tenantId: 't2' }))).toBeNull();
    expect(scopedKey('loads', scope())).not.toBe(scopedKey('loads', scope({ driverId: 'd2' })));
  });

  it('separates filter variants of the same read', async () => {
    const { client } = redisStub();
    const cache = new ShortCacheService({ client } as never);
    await cache.set('loads', scope(), ['all'], '{"cityId":1}');
    expect(await cache.get('loads', scope(), '{"cityId":2}')).toBeNull();
    expect(await cache.get('loads', scope(), '{"cityId":1}')).toEqual(['all']);
  });

  it('invalidates every cached view of a carrier on a queue event', async () => {
    const { client } = redisStub();
    const cache = new ShortCacheService({ client } as never);
    await cache.set('loads', scope(), [{ a: 1 }]);
    await cache.set('halls', scope(), { halls: [] });
    await cache.set('bulk', scope(), { canReserveNow: false });
    await cache.set('loads', scope({ carrierId: 'c2' }), [{ other: true }]);

    await cache.invalidateEvent({ tenantId: 't1', carrierId: 'c1', type: 'unit.reserved' });

    expect(await cache.get('loads', scope())).toBeNull();
    expect(await cache.get('halls', scope())).toBeNull();
    expect(await cache.get('bulk', scope())).toBeNull();
    expect(await cache.get('loads', scope({ carrierId: 'c2' }))).toEqual([{ other: true }]);
  });

  it('never throws when Redis is down (fail-open, uncached read)', async () => {
    const { client } = redisStub({ down: true });
    const cache = new ShortCacheService({ client } as never);
    await expect(cache.set('loads', scope(), [1])).resolves.toBeUndefined();
    await expect(cache.get('loads', scope())).resolves.toBeNull();
    await expect(cache.invalidateEvent({ tenantId: 't1', carrierId: 'c1', type: 'unit.freed' })).resolves.toBeUndefined();
    await expect(cache.invalidateDriver(scope())).resolves.toBeUndefined();
  });

  it('uses a TTL short enough that a missed invalidation cannot mislead for long', () => {
    expect(SHORT_CACHE_MS).toBeGreaterThanOrEqual(1_000);
    expect(SHORT_CACHE_MS).toBeLessThanOrEqual(2_000);
  });
});
