/* global __VU */
/**
 * hall-open — the PRD §7 spike: 1000 drivers arrive as the bag hall opens.
 *
 * Each VU (first iteration only):
 *   login -> GET /driver/queue/halls -> GET /driver/bag -> POST /driver/bag/turn
 *         -> PUT /driver/bag/priorities -> GET /driver/loads?hallCategory=BAG
 * Subsequent iterations keep the sustained read load (hall status + loads) during the hold.
 *
 * Thresholds: http_req_failed < 1%, read p95 < 300 ms, write p95 < 500 ms, no 5xx, no unexpected 4xx.
 *
 *   docker run --rm -i -v "$PWD/infra/k6:/scripts" grafana/k6 run \
 *     -e BASE_URL=http://host.docker.internal:4000 \
 *     -e WEB_ORIGIN=http://localhost:3000 \
 *     --summary-export=/scripts/results/hall-open.json /scripts/hall-open.js
 */
import { check, fail, sleep } from 'k6';
import { DRIVERS, HOLD_SECONDS, RAMP_SECONDS, SETUP_IP, SUMMARY_TREND_STATS, driverIndexForVu, vuIp } from './lib/config.js';
import { authenticateVu, loginOrFail, sessions } from './lib/identity.js';
import { apiGet, apiPost, apiPut, record } from './lib/request.js';

let bootstrapped = false;

export const options = {
  scenarios: {
    hall_open: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: `${RAMP_SECONDS}s`, target: DRIVERS },
        { duration: `${HOLD_SECONDS}s`, target: DRIVERS },
        { duration: '10s', target: 0 },
      ],
      gracefulRampDown: '10s',
      tags: { scenario: 'hall-open' },
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    'http_req_duration{type:read}': ['p(95)<300'],
    'http_req_duration{type:write}': ['p(95)<500'],
    checks: ['rate>0.99'],
    http_5xx: ['count==0'],
    unexpected_status: ['count==0'],
  },
  summaryTrendStats: SUMMARY_TREND_STATS,
};

/** Pick a few valid TIMED bag announcements that every bench driver can prioritise. */
export function setup() {
  loginOrFail(1, SETUP_IP);
  const res = apiGet('/api/driver/loads?hallCategory=BAG&allocation=TIMED', SETUP_IP, {
    name: 'GET setup /driver/loads (bag)',
  });
  if (res.status !== 200) fail(`setup loads failed (${res.status}): ${String(res.body).slice(0, 200)}`);
  let loads = [];
  try {
    loads = res.json();
  } catch (e) {
    fail(`setup loads returned non-JSON: ${String(e)}`);
  }
  const ids = Array.isArray(loads)
    ? loads
        .filter((a) => a && a.allocation === 'TIMED' && a.openUnits > 0)
        .slice(0, 3)
        .map((a) => a.id)
    : [];
  if (ids.length === 0) fail('no TIMED bag announcement with open units — run `pnpm --filter @cb/api db:seed:bench`');
  return { bagAnnouncementIds: ids };
}

function readHalls(ip, vu) {
  const res = apiGet('/api/driver/queue/halls', ip, { name: 'GET /driver/queue/halls' }, vu);
  record(res, [200], 'halls');
  check(res, { 'halls: 200': (r) => r.status === 200 });
  if (res.status === 200) {
    let body = null;
    try {
      body = res.json();
    } catch (e) {
      body = null;
    }
    check(body, { 'halls: non-empty': (b) => b !== null && Array.isArray(b.halls) && b.halls.length >= 1 });
  }
  return res;
}

function readLoads(ip, vu) {
  const res = apiGet('/api/driver/loads?hallCategory=BAG', ip, { name: 'GET /driver/loads' }, vu);
  record(res, [200], 'loads');
  check(res, { 'loads: 200': (r) => r.status === 200 });
  return res;
}

export default function (data) {
  const index = driverIndexForVu(__VU);
  const ip = vuIp(__VU);

  if (!bootstrapped) {
    // k6 clears the cookie jar between iterations, so the session is kept in VU state and sent
    // explicitly on every later request (identity.js `sessions`).
    const auth = authenticateVu(index, ip);
    const csrf = auth.csrf;

    readHalls(ip, __VU);

    const bag = apiGet('/api/driver/bag', ip, { name: 'GET /driver/bag' }, __VU);
    record(bag, [200], 'bag');
    check(bag, { 'bag: 200': (r) => r.status === 200 });
    if (bag.status === 200) {
      let body = null;
      try {
        body = bag.json();
      } catch (e) {
        body = null;
      }
      check(body, { 'bag: canRegister': (b) => b !== null && b.canRegister === true });
    }

    const turn = apiPost('/api/driver/bag/turn', {}, ip, csrf, { name: 'POST /driver/bag/turn' }, undefined, __VU);
    record(turn, [200], 'turn');
    check(turn, { 'turn: 200': (r) => r.status === 200 });

    const priorities = apiPut(
      '/api/driver/bag/priorities',
      { announcementIds: [data.bagAnnouncementIds[0]] },
      ip,
      csrf,
      { name: 'PUT /driver/bag/priorities' },
      __VU,
    );
    record(priorities, [200], 'priorities');
    check(priorities, { 'priorities: 200': (r) => r.status === 200 });

    readLoads(ip, __VU);
    bootstrapped = true;
    return;
  }

  // k6 gives ramp-down a fresh VU id at 0 VUs; keep the token for the VU that is looping now.
  const vu = __VU;
  if (!sessions[vu]) authenticateVu(index, ip);

  // Sustained hall-open read load while the ramp holds at peak VUs.
  readHalls(ip, vu);
  readLoads(ip, vu);
  const reservations = apiGet('/api/driver/reservations?view=active', ip, { name: 'GET /driver/reservations' }, vu);
  record(reservations, [200], 'reservations');
  check(reservations, { 'reservations: 200': (r) => r.status === 200 });
  sleep(2 + Math.random() * 3);
}
