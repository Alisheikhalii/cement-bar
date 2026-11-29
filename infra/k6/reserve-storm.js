/* global __VU */
/**
 * reserve-storm — 50 concurrent drivers race for ONE free load unit.
 *
 * Invariants checked:
 *   - exactly one request returns 201 (`reserve_success count==1`);
 *   - no 5xx / 429 / other unexpected statuses;
 *   - teardown re-reads the load and asserts openUnits==0 and exactly one RESERVED unit
 *     (independent no-overbooking check on top of the DB partial-unique index + FOR UPDATE).
 *
 *   docker run --rm -i -v "$PWD/infra/k6:/scripts" grafana/k6 run \
 *     -e BASE_URL=http://host.docker.internal:4000 \
 *     --summary-export=/scripts/results/reserve-storm.json /scripts/reserve-storm.js
 */
import http from 'k6/http';
import { check, fail } from 'k6';
import { DRIVERS, SETUP_IP, STORM_VUS, SUMMARY_TREND_STATS, driverIndexForVu, vuIp } from './lib/config.js';
import { authenticateVu, loginOrFail } from './lib/identity.js';
import { apiGet, apiPost, record, reserveConflict, reserveSuccess } from './lib/request.js';

/** Distinct bench drivers only: wrapping would make two VUs share one free-reservation quota. */
const VUS = Math.min(STORM_VUS, DRIVERS);

export const options = {
  scenarios: {
    storm: {
      executor: 'per-vu-iterations',
      vus: VUS,
      iterations: 1,
      maxDuration: '2m',
      tags: { scenario: 'reserve-storm' },
    },
  },
  thresholds: {
    // The whole point of the scenario: one winner, not zero and not two.
    reserve_success: ['count==1'],
    http_req_failed: ['rate<0.01'],
    'http_req_duration{type:write}': ['p(95)<500'],
    checks: ['rate>0.99'],
    http_5xx: ['count==0'],
    unexpected_status: ['count==0'],
  },
  summaryTrendStats: SUMMARY_TREND_STATS,
};

/** Find the seeded single-unit FREE announcement (seed-bench: "BENCH STORM FREE UNIT"). */
export function setup() {
  loginOrFail(1, SETUP_IP);
  const list = apiGet('/api/driver/loads?hallCategory=BAG&allocation=FREE', SETUP_IP, {
    name: 'GET setup /driver/loads (free)',
  });
  if (list.status !== 200) fail(`setup free loads failed (${list.status}): ${String(list.body).slice(0, 200)}`);
  let loads = [];
  try {
    loads = list.json();
  } catch (e) {
    fail(`setup free loads returned non-JSON: ${String(e)}`);
  }
  const storm = Array.isArray(loads)
    ? loads.find((a) => a && a.number >= 900000 && a.totalUnits === 1 && a.openUnits === 1)
    : undefined;
  if (!storm) {
    fail('no single-unit FREE bench load — run `pnpm --filter @cb/api db:seed:bench` and retry (fresh unit required)');
  }
  const detail = apiGet(`/api/driver/loads/${storm.id}`, SETUP_IP, { name: 'GET setup storm detail' });
  if (detail.status !== 200) fail(`setup storm detail failed (${detail.status}): ${String(detail.body).slice(0, 200)}`);
  let body = null;
  try {
    body = detail.json();
  } catch (e) {
    fail(`setup storm detail returned non-JSON: ${String(e)}`);
  }
  const unit = Array.isArray(body.units) ? body.units.find((u) => u.state === 'OPEN' && u.allocation === 'FREE') : undefined;
  if (!unit) fail('storm announcement has no OPEN FREE unit');
  return { unitId: unit.id, announcementId: storm.id, totalUnits: storm.totalUnits };
}

export default function (data) {
  const ip = vuIp(__VU);
  const auth = authenticateVu(driverIndexForVu(__VU), ip);
  const key = `storm-${__VU}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const res = apiPost(
    '/api/driver/reservations',
    { unitId: data.unitId, idempotencyKey: key },
    ip,
    auth.csrf,
    { name: 'POST /driver/reservations (storm)' },
    http.expectedStatuses(201, 409),
    __VU,
  );
  if (res.status === 201) reserveSuccess.add(1);
  if (res.status === 409) reserveConflict.add(1);
  record(res, [201, 409], 'reserve');
  check(res, { 'reserve: 201 or 409': (r) => r.status === 201 || r.status === 409 });
}

/** Independent post-condition: the load must now have zero OPEN units and one RESERVED unit. */
export function teardown(data) {
  loginOrFail(1, SETUP_IP);
  const res = apiGet(`/api/driver/loads/${data.announcementId}`, SETUP_IP, { name: 'GET teardown storm detail' });
  record(res, [200], 'teardown');
  check(res, { 'teardown: 200': (r) => r.status === 200 });
  if (res.status !== 200) return;
  let body = null;
  try {
    body = res.json();
  } catch (e) {
    body = null;
  }
  check(body, {
    'storm: no open units left': (b) => b !== null && b.openUnits === 0,
    'storm: exactly one reserved unit': (b) =>
      b !== null && Array.isArray(b.units) && b.units.filter((u) => u.state === 'RESERVED').length === 1,
    'storm: totalUnits unchanged': (b) => b !== null && b.totalUnits === data.totalUnits,
  });
}
