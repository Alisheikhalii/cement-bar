/* global __ENV */
/**
 * Shared environment configuration for the cement-bar k6 suite.
 * All values are plain k6 `-e KEY=VALUE` options; no npm dependencies.
 */

export function envString(name, fallback) {
  const v = __ENV[name];
  return v === undefined || v === '' ? fallback : String(v);
}

export function envInt(name, fallback) {
  const n = Number(__ENV[name]);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

export function envBool(name, fallback) {
  const v = __ENV[name];
  if (v === undefined || v === '') return fallback;
  return !['0', 'false', 'no', 'off'].includes(String(v).toLowerCase());
}

/** API base URL as seen from the k6 process. In Docker: http://host.docker.internal:4000 */
export const BASE_URL = envString('BASE_URL', 'http://localhost:4000').replace(/\/+$/, '');
/** Must equal the API's WEB_ORIGIN (CSRF check for unsafe methods). */
export const WEB_ORIGIN = envString('WEB_ORIGIN', 'http://localhost:3000').replace(/\/+$/, '');
/** Number of seeded benchmark drivers (seed-bench BENCH_DRIVERS). */
export const DRIVERS = envInt('DRIVERS', 1000);
export const PASSWORD = envString('BENCH_PASSWORD', 'Driver@1234');
export const MOBILE_PREFIX = envString('BENCH_MOBILE_PREFIX', '0918');

/**
 * The API trusts loopback/private proxies and derives req.ip from X-Forwarded-For. Giving every
 * VU its own private XFF models 1000 distinct client IPs and keeps the global 100 req/s/IP
 * throttle out of the way. Set USE_XFF=false to measure a true single-IP client (expect 429s).
 */
export const USE_XFF = envBool('USE_XFF', true);

export const RAMP_SECONDS = envInt('RAMP_SECONDS', 30);
export const HOLD_SECONDS = envInt('HOLD_SECONDS', 90);
export const BROWSE_VUS = envInt('BROWSE_VUS', 200);
export const BROWSE_SECONDS = envInt('BROWSE_SECONDS', 120);
export const STORM_VUS = envInt('STORM_VUS', 50);
export const SETUP_IP = envString('SETUP_IP', '10.42.255.254');

/** Must match seed-bench.ts mobileFor(): <prefix><7 digits>, e.g. 09180000001. */
export function mobileFor(index) {
  const safe = Math.max(1, Math.floor(index));
  const i = ((safe - 1) % DRIVERS) + 1;
  return `${MOBILE_PREFIX}${String(i).padStart(7, '0')}`;
}

export function driverIndexForVu(vu) {
  const safe = Math.max(1, Math.floor(vu));
  return ((safe - 1) % DRIVERS) + 1;
}

/** Unique private address per VU (10.42.0.1 .. 10.42.249.250), never routed. */
export function vuIp(vu) {
  const n = Math.max(1, Math.floor(vu));
  const third = Math.floor((n - 1) / 250) % 250;
  const fourth = ((n - 1) % 250) + 1;
  return `10.42.${third}.${fourth}`;
}

/** Trend stats that expose p50/p90/p95/p99 in the console and --summary-export JSON. */
export const SUMMARY_TREND_STATS = ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'];
