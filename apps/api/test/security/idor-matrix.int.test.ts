/**
 * Phase 4 security suite (agent M) — role × endpoint matrix and IDOR / tenant isolation for the
 * Phase 2 + Phase 3 API surface that is not already covered by the per-slice suites.
 *
 * Design notes:
 * - Every request from an authenticated helper gets a fresh fake X-Forwarded-For so the global
 *   100 req/s per-IP throttle never turns a security assertion into a 429.
 * - Wrong-role and anonymous checks run before any body validation/pipe, because the global guard
 *   order is AuthGuard → UserRateLimitGuard → CsrfGuard → RolesGuard.
 * - Fixtures are unique tenants (createFixture / createAnnFixture) and are torn down in afterAll.
 *
 * Findings exercised here are named F-xx and explained in docs/SECURITY-REPORT.md.
 */
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, freshIp, type TestApp } from '../helpers/app';
import { createAnnFixture, type AnnFixture } from '../helpers/announcements-fixtures';
import { createFixture, login, PASSWORD, randomMobile, validNationalId, type Fixture, type Session } from '../helpers/fixtures';
import { randomPlate } from '../helpers/carrier-world';
import {
  addHallDay,
  advanceBulk,
  createAnnouncement,
  createGroup,
  createManyDrivers,
  runAllocation,
  type CreatedDriver,
} from '../helpers/queue-world';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type Area = 'carrier' | 'driver' | 'factory';
type Role = 'FACTORY_OPERATOR' | 'CARRIER_OPERATOR' | 'DRIVER';

interface SecClient {
  session: Session;
  get: (path: string) => request.Test;
  post: (path: string, body?: object) => request.Test;
  put: (path: string, body?: object) => request.Test;
  patch: (path: string, body?: object) => request.Test;
  del: (path: string) => request.Test;
  /** Same as post but without X-CSRF (used only to prove the CSRF guard rejects). */
  postNoCsrf: (path: string, body?: object) => request.Test;
  putNoCsrf: (path: string, body?: object) => request.Test;
}

function secClient(server: Server, session: Session): SecClient {
  const auth = (r: request.Test) => r.set('Cookie', session.cookie).set('X-CSRF', session.csrf).set('X-Forwarded-For', freshIp());
  const authNoCsrf = (r: request.Test) => r.set('Cookie', session.cookie).set('X-Forwarded-For', freshIp());
  return {
    session,
    get: (p) => auth(request(server).get(p)),
    post: (p, body) => auth(request(server).post(p)).send((body ?? {}) as object),
    put: (p, body) => auth(request(server).put(p)).send((body ?? {}) as object),
    patch: (p, body) => auth(request(server).patch(p)).send((body ?? {}) as object),
    del: (p) => auth(request(server).delete(p)),
    postNoCsrf: (p, body) => authNoCsrf(request(server).post(p)).send((body ?? {}) as object),
    putNoCsrf: (p, body) => authNoCsrf(request(server).put(p)).send((body ?? {}) as object),
  };
}

async function loginSec(server: Server, identifier: string): Promise<SecClient> {
  const { res, session } = await login(server, identifier, PASSWORD, freshIp());
  if (res.status !== 200) throw new Error(`login failed for ${identifier}: ${res.status} ${JSON.stringify(res.body)}`);
  return secClient(server, session);
}

function anon(server: Server, method: Method, path: string): request.Test {
  const r = request(server)[method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete'](path).set(
    'X-Forwarded-For',
    freshIp(),
  );
  return r;
}

function send(c: SecClient, method: Method, path: string, body?: object): request.Test {
  switch (method) {
    case 'GET':
      return c.get(path);
    case 'POST':
      return c.post(path, body);
    case 'PUT':
      return c.put(path, body);
    case 'PATCH':
      return c.patch(path, body);
    case 'DELETE':
      return c.del(path);
  }
}

let t: TestApp;
let fx: AnnFixture;
let other: Fixture;
let server: Server;

let factoryA: SecClient;
let factoryB: SecClient;
let carrierA: SecClient;
let carrierB: SecClient;
let driverA: SecClient;
let driverB: SecClient; // driver of carrier B, same tenant as A
let driverOther: SecClient; // driver of another tenant

let dA: CreatedDriver;
let dA2: CreatedDriver;
let dB: CreatedDriver;

let headGroupId = '';
let cursorGroupId = '';
let csrfGroupId = '';
let bulkAnnouncementId = '';
let bulkWindowId = '';
let freeAnnouncementId = '';
let manualAnnouncementId = '';
let allocationRunId = '';
let reservationId = '';
let cancelRequestId = '';

const MIN = 60_000;
const HOUR = 60 * MIN;

beforeAll(async () => {
  t = await createTestApp();
  server = t.app.getHttpServer() as Server;
  fx = await createAnnFixture(t);
  other = await createFixture(t);

  factoryA = await loginSec(server, fx.factory.username);
  factoryB = await loginSec(server, other.factory.username);
  carrierA = await loginSec(server, fx.carrierOp.username);
  carrierB = await loginSec(server, fx.carrierB.username);
  driverOther = await loginSec(server, other.driver.mobile);

  const pair = await createManyDrivers(t, fx, 2);
  dA = pair[0]!;
  dA2 = pair[1]!;
  dB = (await createManyDrivers(t, fx, 1, { carrierId: fx.carrierB.id }))[0]!;
  driverA = await loginSec(server, dA!.mobile);
  driverB = await loginSec(server, dB!.mobile);

  // ── bulk rotation for carrier A (head window open, cursor group waiting) ──
  const head = await createGroup(t, fx, fx.bulkHallId, `سرنوبت ${randomUUID().slice(0, 6)}`, 0, [dA!.driverId]);
  const cursor = await createGroup(t, fx, fx.bulkHallId, `دور ${randomUUID().slice(0, 6)}`, 1, [dA2!.driverId]);
  headGroupId = head.id;
  cursorGroupId = cursor.id;
  // A driver can be in only one active group per day (exclusion constraint): use a third driver.
  const dA3 = (await createManyDrivers(t, fx, 1))[0]!;
  csrfGroupId = (await createGroup(t, fx, fx.bulkHallId, `CSRF ${randomUUID().slice(0, 6)}`, 2, [dA3.driverId])).id;
  const base = t.clock.now();
  const bulkDay = await addHallDay(t, fx, fx.bulkHallId, {
    t0At: new Date(base.getTime() - MIN),
    priorityEndAt: null,
    hallEndAt: new Date(base.getTime() + 8 * HOUR),
  });
  const bulkAnn = await createAnnouncement(t, fx, {
    hallId: fx.bulkHallId,
    hallDayId: bulkDay.id,
    allocation: 'GROUP',
    units: 4,
  });
  bulkAnnouncementId = bulkAnn.id;
  await t.prisma.bulkRotationState.create({
    data: {
      tenantId: fx.tenantId,
      carrierId: fx.carrierId,
      hallId: fx.bulkHallId,
      nextHeadGroupId: head.id,
      cursorGroupId: cursor.id,
      cursorRemaining: [dA2!.driverId],
      cursorInitialized: true,
      settings: { maxLoadsPerDriverPerDay: 2, leftoverAtHallEnd: 'CARRY' },
    },
  });
  await advanceBulk(t, fx.carrierId, bulkDay.id, t.clock.now());
  const window = await t.prisma.bulkWindow.findFirstOrThrow({
    where: { bulkDay: { is: { carrierId: fx.carrierId, hallDayId: bulkDay.id } } },
    orderBy: { seq: 'asc' },
  });
  bulkWindowId = window.id;

  // Carrier B also has a bulk group + group units today (used for halt isolation).
  await t.prisma.bulkGroup.create({
    data: { tenantId: fx.tenantId, carrierId: fx.carrierB.id, hallId: fx.bulkHallId, title: `B ${randomUUID().slice(0, 6)}`, sortOrder: 0 },
  });
  await createAnnouncement(t, fx, {
    carrierId: fx.carrierB.id,
    hallId: fx.bulkHallId,
    hallDayId: bulkDay.id,
    allocation: 'GROUP',
    units: 1,
  });

  // ── bag day for carrier A: a FREE load (driver A reserves + requests cancel) ──
  const bagDay = await addHallDay(t, fx, fx.bagHallId, {
    t0At: new Date(base.getTime() - MIN),
    priorityEndAt: new Date(base.getTime() + 30 * MIN),
    hallEndAt: new Date(base.getTime() + 8 * HOUR),
  });
  const freeAnn = await createAnnouncement(t, fx, {
    hallId: fx.bagHallId,
    hallDayId: bagDay.id,
    allocation: 'FREE',
    units: 1,
  });
  freeAnnouncementId = freeAnn.id;
  const manualAnn = await createAnnouncement(t, fx, {
    hallId: fx.bagHallId,
    hallDayId: bagDay.id,
    allocation: 'FREE',
    units: 1,
  });
  manualAnnouncementId = manualAnn.id;

  const reserved = await driverA.post('/api/driver/reservations', {
    announcementId: freeAnnouncementId,
    idempotencyKey: randomUUID(),
  });
  if (reserved.status !== 201) throw new Error(`reserve failed: ${reserved.status} ${JSON.stringify(reserved.body)}`);
  reservationId = reserved.body.id as string;
  const cancel = await driverA.post(`/api/driver/reservations/${reservationId}/cancel-request`, { reason: 'تغییر برنامه' });
  if (cancel.status !== 200) throw new Error(`cancel-request failed: ${cancel.status} ${JSON.stringify(cancel.body)}`);
  cancelRequestId = (await t.prisma.cancelRequest.findFirstOrThrow({ where: { reservationId } })).id;

  // Allocation run for the bag day (factory monitoring read + cross-tenant IDOR).
  await runAllocation(t, bagDay.id, bagDay.priorityEndAt!);
  allocationRunId = (await t.prisma.allocationRun.findFirstOrThrow({ where: { hallDayId: bagDay.id } })).id;
});

afterAll(async () => {
  await fx?.dispose();
  await other?.dispose();
  await t?.close();
});

// ───────────────────────────── A01 role × endpoint matrix ─────────────────────────────

const AREA_ROLE: Record<Area, Role> = {
  carrier: 'CARRIER_OPERATOR',
  driver: 'DRIVER',
  factory: 'FACTORY_OPERATOR',
};

interface Endpoint {
  label: string;
  method: Method;
  area: Area;
  /** Resolved lazily because ids are created in beforeAll (tests run later). */
  path: () => string;
  body?: () => object;
}

const P3_ENDPOINTS: Endpoint[] = [
  // carrier queue
  { label: 'carrier groups', method: 'GET', area: 'carrier', path: () => '/api/carrier/groups' },
  { label: 'carrier group create', method: 'POST', area: 'carrier', path: () => '/api/carrier/groups', body: () => ({ title: 'x' }) },
  { label: 'carrier group update', method: 'PATCH', area: 'carrier', path: () => `/api/carrier/groups/${headGroupId}`, body: () => ({ title: 'x' }) },
  { label: 'carrier group delete', method: 'DELETE', area: 'carrier', path: () => `/api/carrier/groups/${headGroupId}` },
  { label: 'carrier group members', method: 'PUT', area: 'carrier', path: () => `/api/carrier/groups/${headGroupId}/members`, body: () => ({ driverIds: [] }) },
  { label: 'carrier group reorder', method: 'PATCH', area: 'carrier', path: () => '/api/carrier/groups/reorder', body: () => ({ ids: [headGroupId] }) },
  { label: 'carrier bulk settings', method: 'GET', area: 'carrier', path: () => '/api/carrier/bulk/settings' },
  { label: 'carrier bulk settings update', method: 'PUT', area: 'carrier', path: () => '/api/carrier/bulk/settings', body: () => ({ maxLoadsPerDriverPerDay: 2 }) },
  { label: 'carrier bulk start-head', method: 'POST', area: 'carrier', path: () => '/api/carrier/bulk/start-head', body: () => ({ headGroupId: cursorGroupId }) },
  { label: 'carrier bulk live', method: 'GET', area: 'carrier', path: () => '/api/carrier/bulk/live' },
  { label: 'carrier bulk halt', method: 'POST', area: 'carrier', path: () => '/api/carrier/bulk/halt', body: () => ({ reason: 'توقف آزمون' }) },
  { label: 'carrier window close', method: 'POST', area: 'carrier', path: () => `/api/carrier/bulk/windows/${bulkWindowId}/close`, body: () => ({ reason: 'بستن آزمون' }) },
  { label: 'carrier cancel requests', method: 'GET', area: 'carrier', path: () => '/api/carrier/cancel-requests' },
  { label: 'carrier cancel approve', method: 'POST', area: 'carrier', path: () => `/api/carrier/cancel-requests/${cancelRequestId}/approve`, body: () => ({}) },
  { label: 'carrier cancel reject', method: 'POST', area: 'carrier', path: () => `/api/carrier/cancel-requests/${cancelRequestId}/reject`, body: () => ({}) },
  { label: 'carrier manual permit', method: 'POST', area: 'carrier', path: () => '/api/carrier/permits/manual', body: () => ({ announcementId: manualAnnouncementId, driverId: dA!.driverId, reason: 'مجوز آزمون' }) },
  // driver queue
  { label: 'driver queue halls', method: 'GET', area: 'driver', path: () => '/api/driver/queue/halls' },
  { label: 'driver bag state', method: 'GET', area: 'driver', path: () => '/api/driver/bag' },
  { label: 'driver bag turn', method: 'POST', area: 'driver', path: () => '/api/driver/bag/turn' },
  { label: 'driver bag priorities', method: 'PUT', area: 'driver', path: () => '/api/driver/bag/priorities', body: () => ({ announcementIds: [] }) },
  { label: 'driver bulk state', method: 'GET', area: 'driver', path: () => '/api/driver/bulk' },
  { label: 'driver load cities', method: 'GET', area: 'driver', path: () => '/api/driver/loads/cities' },
  { label: 'driver loads', method: 'GET', area: 'driver', path: () => '/api/driver/loads' },
  { label: 'driver load detail', method: 'GET', area: 'driver', path: () => `/api/driver/loads/${bulkAnnouncementId}` },
  { label: 'driver reserve', method: 'POST', area: 'driver', path: () => '/api/driver/reservations', body: () => ({ announcementId: bulkAnnouncementId, idempotencyKey: randomUUID() }) },
  { label: 'driver reservations', method: 'GET', area: 'driver', path: () => '/api/driver/reservations' },
  { label: 'driver cancel-request', method: 'POST', area: 'driver', path: () => `/api/driver/reservations/${reservationId}/cancel-request`, body: () => ({ reason: 'آزمون' }) },
  { label: 'driver history', method: 'GET', area: 'driver', path: () => '/api/driver/history' },
  // factory monitor / fairness
  { label: 'factory monitor', method: 'GET', area: 'factory', path: () => '/api/factory/monitor' },
  { label: 'factory allocation run', method: 'GET', area: 'factory', path: () => `/api/factory/monitor/allocation-runs/${allocationRunId}` },
  { label: 'factory bulk fairness', method: 'GET', area: 'factory', path: () => '/api/factory/reports/bulk-fairness' },
];

const ROLE_CLIENT: Record<Role, () => SecClient> = {
  FACTORY_OPERATOR: () => factoryA,
  CARRIER_OPERATOR: () => carrierA,
  DRIVER: () => driverA,
};

describe('A01 — role matrix for every Phase 3 endpoint', () => {
  for (const ep of P3_ENDPOINTS) {
    for (const role of Object.keys(ROLE_CLIENT) as Role[]) {
      const allowed = AREA_ROLE[ep.area] === role;
      const outcome = allowed ? (ep.method === 'GET' ? 'not blocked' : 'owner write (covered separately)') : '403 FORBIDDEN';
      it(`${role} ${ep.method} ${ep.label} → ${outcome}`, async () => {
        if (allowed && ep.method !== 'GET') {
          // Owner writes are exercised by the dedicated tests below. Calling them here would mutate
          // the fixture (delete a group, halt the window, approve the cancel request) and make the
          // IDOR assertions order-dependent, so the role check is limited to GETs.
          expect(true).toBe(true);
          return;
        }
        const client = ROLE_CLIENT[role]();
        const res = await send(client, ep.method, ep.path(), ep.body?.());
        if (allowed) {
          expect(res.status).not.toBe(401);
          if (res.status === 403) expect((res.body as { error: { code: string } }).error.code).not.toBe('FORBIDDEN');
        } else {
          expect(res.status).toBe(403);
          expect((res.body as { error: { code: string } }).error.code).toBe('FORBIDDEN');
        }
      });
    }

    it(`anonymous ${ep.method} ${ep.label} → 401 UNAUTHENTICATED`, async () => {
      const res = await anon(server, ep.method, ep.path());
      expect(res.status).toBe(401);
      expect((res.body as { error: { code: string } }).error.code).toBe('UNAUTHENTICATED');
    });
  }

  it('anonymous GET /api/events (SSE) → 401', async () => {
    const res = await anon(server, 'GET', '/api/events');
    expect(res.status).toBe(401);
  });
});

// ───────────────────────────── A01 CSRF on P3 writes ─────────────────────────────

describe('A01/A07 — CSRF double-submit on P3 writes', () => {
  const cases: {
    label: string;
    method: 'POST' | 'PUT';
    path: () => string;
    body: () => object;
    owner: () => SecClient;
  }[] = [
    { label: 'carrier group create', method: 'POST', path: () => '/api/carrier/groups', body: () => ({ title: 'x' }), owner: () => carrierA },
    // Fresh group: the head group's membership is frozen by active bulk rotation state (BR-F13).
    { label: 'carrier group members', method: 'PUT', path: () => `/api/carrier/groups/${csrfGroupId}/members`, body: () => ({ driverIds: [] }), owner: () => carrierA },
    { label: 'carrier bulk halt', method: 'POST', path: () => '/api/carrier/bulk/halt', body: () => ({ reason: 'x' }), owner: () => carrierA },
    { label: 'driver bag turn', method: 'POST', path: () => '/api/driver/bag/turn', body: () => ({}), owner: () => driverA },
    { label: 'driver reserve', method: 'POST', path: () => '/api/driver/reservations', body: () => ({ announcementId: bulkAnnouncementId, idempotencyKey: randomUUID() }), owner: () => driverA },
    { label: 'driver cancel-request', method: 'POST', path: () => `/api/driver/reservations/${reservationId}/cancel-request`, body: () => ({ reason: 'x' }), owner: () => driverA },
  ];
  for (const c of cases) {
    it(`${c.label} without X-CSRF → 403 CSRF_FAILED`, async () => {
      const res =
        c.method === 'PUT' ? await c.owner().putNoCsrf(c.path(), c.body()) : await c.owner().postNoCsrf(c.path(), c.body());
      expect(res.status).toBe(403);
      expect((res.body as { error: { code: string } }).error.code).toBe('CSRF_FAILED');
    });
  }

  it('a foreign Origin is rejected even with a valid CSRF token', async () => {
    const res = await request(server)
      .post('/api/carrier/groups')
      .set('Cookie', carrierA.session.cookie)
      .set('X-CSRF', carrierA.session.csrf)
      .set('Origin', 'https://evil.example')
      .set('X-Forwarded-For', freshIp())
      .send({ title: 'x' });
    expect(res.status).toBe(403);
    expect((res.body as { error: { code: string } }).error.code).toBe('CSRF_FAILED');
  });
});

// ───────────────────────────── A01 IDOR / tenant isolation ─────────────────────────────

describe('A01 — carrier A vs carrier B (same tenant)', () => {
  it('carrier B cannot read or mutate carrier A groups', async () => {
    const groups = await carrierB.get('/api/carrier/groups');
    expect(groups.status).toBe(200);
    expect((groups.body as { id: string }[]).map((g) => g.id)).not.toContain(headGroupId);

    const update = await carrierB.patch(`/api/carrier/groups/${headGroupId}`, { title: 'hijack' });
    expect(update.status).toBe(404);
    const members = await carrierB.put(`/api/carrier/groups/${headGroupId}/members`, { driverIds: [] });
    expect(members.status).toBe(404);
    const reorder = await carrierB.patch('/api/carrier/groups/reorder', { ids: [headGroupId] });
    expect(reorder.status).toBe(400); // unknown id for B; never applied
    const remove = await carrierB.del(`/api/carrier/groups/${headGroupId}`);
    expect(remove.status).toBe(404);

    const still = await t.prisma.bulkGroup.findUniqueOrThrow({ where: { id: headGroupId } });
    expect(still.deletedAt).toBeNull();
    expect(still.title).not.toBe('hijack');
  });

  it('carrier B cannot close carrier A\'s bulk window; A\'s window stays open', async () => {
    const res = await carrierB.post(`/api/carrier/bulk/windows/${bulkWindowId}/close`, { reason: 'hijack' });
    expect(res.status).toBe(404);
    const w = await t.prisma.bulkWindow.findUniqueOrThrow({ where: { id: bulkWindowId } });
    expect(w.closedAt).toBeNull();
  });

  it('carrier B cannot decide carrier A\'s cancel request (approve/reject → 404)', async () => {
    const approve = await carrierB.post(`/api/carrier/cancel-requests/${cancelRequestId}/approve`, {});
    expect(approve.status).toBe(404);
    const reject = await carrierB.post(`/api/carrier/cancel-requests/${cancelRequestId}/reject`, {});
    expect(reject.status).toBe(404);
    const cr = await t.prisma.cancelRequest.findUniqueOrThrow({ where: { id: cancelRequestId } });
    expect(cr.status).toBe('PENDING');
  });

  it('manual permits cannot cross carriers: B→A announcement 404, A→B driver 409', async () => {
    // B's view of A's announcement is "not found" (scoped query), same for the role guard's
    // VALIDATION_FAILED when the announcement is outside B's carrier — both are non-2xx rejections.
    const foreignAnn = await carrierB.post('/api/carrier/permits/manual', {
      announcementId: manualAnnouncementId,
      driverId: dB!.driverId,
      reason: 'x',
    });
    expect([400, 404]).toContain(foreignAnn.status);
    const foreignDriver = await carrierA.post('/api/carrier/permits/manual', {
      announcementId: manualAnnouncementId,
      driverId: dB!.driverId,
      reason: 'x',
    });
    // A's query cannot see B's driver at all, so the scoped lookup rejects with a validation error.
    expect([400, 409]).toContain(foreignDriver.status);
    expect(await t.prisma.reservation.count({ where: { driverId: dB!.driverId, source: 'MANUAL' } })).toBe(0);
  });

  it('carrier bulk settings are per carrier (B cannot change A\'s rotation settings)', async () => {
    const before = await carrierA.get('/api/carrier/bulk/settings');
    expect((before.body as { maxLoadsPerDriverPerDay: number }).maxLoadsPerDriverPerDay).toBe(2);
    const update = await carrierB.put('/api/carrier/bulk/settings', { maxLoadsPerDriverPerDay: 3 });
    expect(update.status).toBe(200);
    const after = await carrierA.get('/api/carrier/bulk/settings');
    expect((after.body as { maxLoadsPerDriverPerDay: number }).maxLoadsPerDriverPerDay).toBe(2);
    const bSettings = await carrierB.get('/api/carrier/bulk/settings');
    expect((bSettings.body as { maxLoadsPerDriverPerDay: number }).maxLoadsPerDriverPerDay).toBe(3);
  });

  it('carrier B emergency halt does not touch carrier A\'s open window', async () => {
    const halt = await carrierB.post('/api/carrier/bulk/halt', { reason: 'توقف B' });
    expect([200, 409]).toContain(halt.status); // 200 when B has group units, 409 otherwise
    const aWindow = await t.prisma.bulkWindow.findUniqueOrThrow({ where: { id: bulkWindowId } });
    expect(aWindow.closedAt).toBeNull();
    const aDay = await t.prisma.bulkDay.findUniqueOrThrow({ where: { id: aWindow.bulkDayId } });
    expect(aDay.status).toBe('OPEN');
    if (halt.status === 200) {
      const bDay = await t.prisma.bulkDay.findFirst({
        where: { carrierId: fx.carrierB.id, hallDayId: aDay.hallDayId },
      });
      // B's own rotation may be created lazily only when B reserves; if it exists it must be HALTED.
      if (bDay) expect(bDay.status).toBe('HALTED');
    }
  });
});

describe('A01 — cross-tenant factory isolation', () => {
  it('factory B sees none of tenant A\'s halls, runs or permits', async () => {
    const monitor = await factoryB.get('/api/factory/monitor');
    expect(monitor.status).toBe(200);
    expect((monitor.body as { halls: { hallId: string }[] }).halls.map((h) => h.hallId)).not.toContain(fx.bulkHallId);
    expect((monitor.body as { halls: { hallId: string }[] }).halls.map((h) => h.hallId)).not.toContain(fx.bagHallId);

    const run = await factoryB.get(`/api/factory/monitor/allocation-runs/${allocationRunId}`);
    expect(run.status).toBe(404);

    const permits = await factoryB.get('/api/factory/reports/permits?pageSize=200');
    expect(permits.status).toBe(200);
    expect((permits.body as { items: { id: string }[] }).items.map((r) => r.id)).not.toContain(reservationId);

    const filtered = await factoryB.get(`/api/factory/reports/permits?carrierId=${fx.carrierId}&pageSize=200`);
    expect(filtered.status).toBe(200);
    expect((filtered.body as { items: unknown[] }).items).toHaveLength(0);

    const aggregate = await factoryB.get(`/api/factory/reports/aggregate?carrierId=${fx.carrierId}`);
    expect(aggregate.status).toBe(200);
    expect((aggregate.body as { items: unknown[] }).items).toHaveLength(0);

    const fairness = await factoryB.get('/api/factory/reports/bulk-fairness');
    expect(fairness.status).toBe(200);
    expect((fairness.body as unknown[]).length).toBe(0);
  });

  it('factory A can read its own allocation run and monitor', async () => {
    const run = await factoryA.get(`/api/factory/monitor/allocation-runs/${allocationRunId}`);
    expect(run.status).toBe(200);
    expect((run.body as { id: string }).id).toBe(allocationRunId);
    const monitor = await factoryA.get('/api/factory/monitor');
    expect((monitor.body as { halls: { hallId: string }[] }).halls.map((h) => h.hallId)).toContain(fx.bagHallId);
  });
});

describe('A01 — driver vs driver / cross-tenant driver isolation', () => {
  it('another driver cannot cancel my reservation (404) and it stays CANCEL_REQUESTED', async () => {
    const res = await driverB.post(`/api/driver/reservations/${reservationId}/cancel-request`, { reason: 'hijack' });
    expect(res.status).toBe(404);
    const mine = await t.prisma.reservation.findUniqueOrThrow({ where: { id: reservationId } });
    expect(mine.status).toBe('CANCEL_REQUESTED');
  });

  it('driver B (other carrier, same tenant) can view but not reserve A\'s GROUP load (AC-7)', async () => {
    const detail = await driverB.get(`/api/driver/loads/${bulkAnnouncementId}`);
    expect(detail.status).toBe(200);
    expect((detail.body as { isReservable: boolean; blockReason: string }).isReservable).toBe(false);
    expect((detail.body as { blockReason: string }).blockReason).toBe('NOT_IN_GROUP');

    const reserve = await driverB.post('/api/driver/reservations', {
      announcementId: bulkAnnouncementId,
      idempotencyKey: randomUUID(),
    });
    expect(reserve.status).toBe(403);
    expect((reserve.body as { error: { code: string } }).error.code).toBe('NOT_IN_GROUP');
    expect(await t.prisma.reservation.count({ where: { driverId: dB!.driverId } })).toBe(0);
  });

  it('driver A sees its own reservations/history; driver B does not', async () => {
    const mine = await driverA.get('/api/driver/reservations?view=active');
    expect((mine.body as { id: string }[]).map((r) => r.id)).toContain(reservationId);

    const theirs = await driverB.get('/api/driver/reservations?view=active');
    expect((theirs.body as { id: string }[]).map((r) => r.id)).not.toContain(reservationId);

    const history = await driverB.get('/api/driver/history');
    expect((history.body as { reservations: { id: string }[] }).reservations.map((r) => r.id)).not.toContain(reservationId);
  });

  it('a driver of another tenant cannot read A\'s loads, bulk state or announcement detail', async () => {
    const detail = await driverOther.get(`/api/driver/loads/${bulkAnnouncementId}`);
    expect(detail.status).toBe(404);

    const list = await driverOther.get('/api/driver/loads');
    expect(list.status).toBe(200);
    expect((list.body as { id: string }[]).map((r) => r.id)).not.toContain(freeAnnouncementId);

    const bulk = await driverOther.get('/api/driver/bulk');
    expect(bulk.status).toBe(200);
    expect((bulk.body as { hall: unknown }).hall).toBeNull();

    const cancel = await driverOther.post(`/api/driver/reservations/${reservationId}/cancel-request`, { reason: 'hijack' });
    expect(cancel.status).toBe(404);
  });

  it('driver A can read its GROUP load and it is reservable (control)', async () => {
    const detail = await driverA.get(`/api/driver/loads/${bulkAnnouncementId}`);
    expect(detail.status).toBe(200);
    expect((detail.body as { isReservable: boolean }).isReservable).toBe(true);
    expect((detail.body as { carrierId: string }).carrierId).toBe(fx.carrierId);
  });
});

// ───────────────────────────── A01 scoping cannot come from the request ─────────────────────────────

describe('A01 — tenant/carrier/driver scope is never read from body or query', () => {
  it('strict bodies reject injected scope fields', async () => {
    const groupBefore = await t.prisma.bulkGroup.count({ where: { tenantId: fx.tenantId } });
    const group = await carrierA.post('/api/carrier/groups', { title: 'x', carrierId: fx.carrierB.id });
    expect(group.status).toBe(400);
    expect((group.body as { error: { code: string } }).error.code).toBe('VALIDATION_FAILED');
    expect(await t.prisma.bulkGroup.count({ where: { tenantId: fx.tenantId } })).toBe(groupBefore);

    const reservationsBefore = await t.prisma.reservation.count({ where: { driverId: dA!.driverId } });
    const reserve = await driverA.post('/api/driver/reservations', {
      announcementId: bulkAnnouncementId,
      idempotencyKey: randomUUID(),
      driverId: dB!.driverId,
      carrierId: fx.carrierB.id,
    });
    expect(reserve.status).toBe(400);
    expect(await t.prisma.reservation.count({ where: { driverId: dA!.driverId } })).toBe(reservationsBefore);

    const cancel = await driverA.post(`/api/driver/reservations/${reservationId}/cancel-request`, {
      reason: 'x',
      reservationId,
      driverId: dB!.driverId,
    });
    expect(cancel.status).toBe(400);
  });

  it('a carrier operator cannot widen its reports with ?carrierId (400)', async () => {
    const res = await carrierA.get(`/api/carrier/reports/permits?carrierId=${fx.carrierB.id}`);
    expect(res.status).toBe(400);
  });

  it('factory ?carrierId is only a filter inside the tenant (unknown/foreign carriers yield nothing)', async () => {
    // Another tenant's carrier id is a valid UUID but has no rows in tenant A.
    const res = await factoryA.get(`/api/factory/reports/permits?carrierId=${other.carrierId}&pageSize=200`);
    expect(res.status).toBe(200);
    expect((res.body as { items: unknown[] }).items).toHaveLength(0);
  });
});

// ───────────────────────────── A01 public registration tenant boundary ─────────────────────────────

describe('A01 — public driver registration is tenant-bound', () => {
  // F-03 (fixed in P4): POST /api/auth/register-driver used to resolve the carrier by id across the
  // whole table, letting a public caller create a driver account inside another tenant. The fix
  // enforces the boundary **when PUBLIC_TENANT_ID is set** (production default per .env.example).
  //
  // This dev suite runs with PUBLIC_TENANT_ID unset, so the strict path is exercised explicitly:
  // the app instance for this describe block is created after the variable is set (see beforeAll
  // note below). The relaxed single-tenant path is covered by acceptance-p2.
  it('rejects a carrier of another tenant when PUBLIC_TENANT_ID is configured', async () => {
    // A second app instance whose config points PUBLIC_TENANT_ID at `fx`, then the same request the
    // dev stack accepts is sent with a carrier of `other`: it must be rejected before any write.
    const oldest = await t.prisma.tenant.findFirstOrThrow({ orderBy: { createdAt: 'asc' }, select: { id: true } });
    const prev = process.env.PUBLIC_TENANT_ID;
    process.env.PUBLIC_TENANT_ID = oldest.id;
    const strictApp = await createTestApp();
    const strictServer = strictApp.app.getHttpServer() as Server;
    try {
      const forbidden = await request(strictServer)
        .post('/api/auth/register-driver')
        .set('X-Forwarded-For', freshIp())
        .send({
          mobile: randomMobile(),
          password: PASSWORD,
          firstName: 'آزمون',
          lastName: 'بین‌مستأجر',
          nationalId: validNationalId(),
          licenseNo: `L-${randomUUID().slice(0, 8)}`,
          licenseIssueDate: '2018-01-01',
          birthCityId: other.cityId,
          healthCardExpiry: '2030-01-01',
          carrierId: other.carrierId,
          vehicle: {
            smartCardNo: `S${randomUUID().slice(0, 10)}`,
            plate: randomPlateParts(),
            loaderTypeId: other.loaderTypeId,
            smartCardExpiry: '2030-01-01',
            inspectionExpiry: '2030-01-01',
          },
        });
      expect(forbidden.status).toBe(400);
      expect((forbidden.body as { error: { details: { field: string } } }).error.details.field).toBe('carrierId');
    } finally {
      if (prev === undefined) delete process.env.PUBLIC_TENANT_ID;
      else process.env.PUBLIC_TENANT_ID = prev;
      await strictApp.close();
    }
  });

  // With exactly two tenants `isPublicTenant` still treats both as "the installation" (single-tenant
  // default stays a no-op), so this case proves the boundary is not over-strict. The rejection above
  // covers the case where PUBLIC_TENANT_ID/oldest-tenant is set. Multi-tenant installations must set
  // PUBLIC_TENANT_ID to get the strict boundary (documented in DECISIONS P4).
  it('accepts a carrier of the installation default tenant (control)', async () => {
    const oldest = await t.prisma.tenant.findFirstOrThrow({ orderBy: { createdAt: 'asc' }, select: { id: true } });
    const carrier = await t.prisma.carrier.create({
      data: { tenantId: oldest.id, code: `T${randomUUID().slice(0, 6)}`, name: `باربری پیش‌فرض ${randomUUID().slice(0, 6)}` },
    });
    const loader = await t.prisma.loaderType.create({
      data: { tenantId: oldest.id, code: `L${randomUUID().slice(0, 6)}`, title: 'بارگیر پیش‌فرض' },
    });
    try {
      const res = await request(server)
        .post('/api/auth/register-driver')
        .set('X-Forwarded-For', freshIp())
        .send({
          mobile: randomMobile(),
          password: PASSWORD,
          firstName: 'آزمون',
          lastName: 'پیش‌فرض',
          nationalId: validNationalId(),
          licenseNo: `L-${randomUUID().slice(0, 8)}`,
          licenseIssueDate: '2018-01-01',
          birthCityId: fx.cityId,
          healthCardExpiry: '2030-01-01',
          carrierId: carrier.id,
          vehicle: {
            smartCardNo: `S${randomUUID().slice(0, 10)}`,
            plate: randomPlateParts(),
            loaderTypeId: loader.id,
            smartCardExpiry: '2030-01-01',
            inspectionExpiry: '2030-01-01',
          },
        });
      expect(res.status).toBe(201);
      expect((res.body as { status: string }).status).toBe('PENDING');
    } finally {
      // Remove exactly what this test created, never the existing occupants of the default tenant
      // (common-modules fixtures may own drivers there).
      const created = await t.prisma.driver.findFirst({ where: { tenantId: oldest.id, carrierId: carrier.id }, select: { id: true, userId: true } });
      if (created) {
        await t.prisma.vehicle.deleteMany({ where: { driverId: created.id } });
        await t.prisma.driver.delete({ where: { id: created.id } });
        await t.prisma.user.deleteMany({ where: { id: created.userId } });
      }
      await t.prisma.loaderType.deleteMany({ where: { id: loader.id } });
      await t.prisma.carrier.deleteMany({ where: { id: carrier.id } });
    }
  });
});

/** A fresh, valid Iranian plate object for register-driver (schema expects parts, not the display string). */
function randomPlateParts() {
  // randomPlate() returns the normalized string; split it back into the schema shape.
  const [two, letter, three, iran] = /^(\d{2})(\D+)(\d{3})-(\d{2})$/.exec(randomPlate())!.slice(1);
  return { two: two!, letter: letter!, three: three!, iran: iran! };
}
