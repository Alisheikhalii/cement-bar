/* global __VU */
/**
 * browse — sustained read-only load on the driver hall views.
 *
 * Every VU logs in once, then loops: hall status, bag hall, load list, active reservations.
 * `/driver/loads` is deliberately included because it also lazily advances the driver's bulk
 * rotation (the real read path); this is the heaviest query and the one most likely to miss the
 * 300 ms read target.
 *
 *   docker run --rm -i -v "$PWD/infra/k6:/scripts" grafana/k6 run \
 *     -e BASE_URL=http://host.docker.internal:4000 -e BROWSE_VUS=200 \
 *     --summary-export=/scripts/results/browse.json /scripts/browse.js
 */
import { check, sleep } from 'k6';
import { BROWSE_SECONDS, BROWSE_VUS, SUMMARY_TREND_STATS, driverIndexForVu, vuIp } from './lib/config.js';
import { authenticateVu } from './lib/identity.js';
import { apiGet, record } from './lib/request.js';

let authenticated = false;

export const options = {
  scenarios: {
    browse: {
      executor: 'constant-vus',
      vus: BROWSE_VUS,
      duration: `${BROWSE_SECONDS}s`,
      gracefulStop: '10s',
      tags: { scenario: 'browse' },
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    'http_req_duration{type:read}': ['p(95)<300'],
    checks: ['rate>0.99'],
    http_5xx: ['count==0'],
    unexpected_status: ['count==0'],
  },
  summaryTrendStats: SUMMARY_TREND_STATS,
};

function read(ip, path, name, vu) {
  const res = apiGet(path, ip, { name }, vu);
  record(res, [200], name);
  check(res, { [`${name}: 200`]: (r) => r.status === 200 });
  return res;
}

export default function () {
  const vu = __VU;
  const ip = vuIp(vu);
  if (!authenticated) {
    // k6 clears the cookie jar between iterations; authenticateVu keeps the token in VU state and
    // every request below echoes it explicitly (identity.js).
    authenticateVu(driverIndexForVu(vu), ip);
    authenticated = true;
  }

  read(ip, '/api/driver/queue/halls', 'GET /driver/queue/halls', vu);
  read(ip, '/api/driver/bag', 'GET /driver/bag', vu);
  read(ip, '/api/driver/loads?hallCategory=BAG', 'GET /driver/loads', vu);
  read(ip, '/api/driver/reservations?view=active', 'GET /driver/reservations', vu);
  sleep(1 + Math.random() * 2);
}
