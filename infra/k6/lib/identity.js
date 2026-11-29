/**
 * Driver authentication + cookie/CSRF helpers.
 *
 * The API sets three cookies on POST /api/auth/login:
 *   at (httpOnly), rt (httpOnly) and csrf (readable, double-submit).
 * Every unsafe request must echo csrf in `X-CSRF` (CsrfGuard) and, when an Origin is sent,
 * it must equal the API's WEB_ORIGIN.
 */
import http from 'k6/http';
import { fail } from 'k6';
import { BASE_URL, WEB_ORIGIN, PASSWORD, USE_XFF, mobileFor } from './config.js';

/**
 * k6 resets the per-VU cookie jar at the start of every iteration, so a session established in
 * iteration 1 is gone by iteration 2. Each VU therefore keeps its access token and echoes it as a
 * Cookie header — the same `at=…` cookie the browser sends — for the rest of the run.
 *
 * @typedef {{ mobile: string, csrf: string, accessToken: string }} K6Session
 */

/** Stored per-VU session (module-level state survives across iterations of the same VU). */
export const sessions = {};

/** Headers for every request; X-Forwarded-For gives each VU a distinct client IP. */
export function ipHeaders(ip) {
  return USE_XFF ? { 'X-Forwarded-For': ip } : {};
}

/** Cookie header for a stored session (empty when the VU has not logged in yet). */
export function cookieHeader(vu) {
  const s = sessions[vu];
  return s && s.accessToken ? { Cookie: `${accessCookieName()}=${s.accessToken}` } : {};
}

/** The access cookie is `__Host-at` only when the API runs with COOKIE_SECURE=true. */
function accessCookieName() {
  return __ENV.COOKIE_SECURE === 'true' ? '__Host-at' : 'at';
}

export function readHeaders(ip, vu) {
  return { Accept: 'application/json', ...ipHeaders(ip), ...(vu === undefined ? {} : cookieHeader(vu)) };
}

export function writeHeaders(ip, csrf, vu) {
  return {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    Origin: WEB_ORIGIN,
    'X-CSRF': csrf,
    ...ipHeaders(ip),
    ...(vu === undefined ? {} : cookieHeader(vu)),
  };
}

/** k6 stores response cookies in the per-VU jar. Handles both array and scalar cookie shapes. */
export function csrfFromJar(url = BASE_URL) {
  const cookies = http.cookieJar().cookiesForURL(url);
  const value = cookies['csrf'];
  if (value === undefined || value === null) return null;
  return Array.isArray(value) ? value[0] : String(value);
}

/** Raw login (no assertions); returns the response and the mobile used. */
export function login(index, ip) {
  const mobile = mobileFor(index);
  const res = http.post(
    `${BASE_URL}/api/auth/login`,
    JSON.stringify({ identifier: mobile, password: PASSWORD, deviceInfo: 'k6-benchmark' }),
    {
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...ipHeaders(ip) },
      tags: { type: 'auth', name: 'POST /api/auth/login' },
    },
  );
  return { res, mobile };
}

/** Logs a driver in, aborting the VU (or setup) with a clear message on failure. */
export function loginOrFail(index, ip) {
  const { res, mobile } = login(index, ip);
  if (res.status !== 200) {
    fail(`login failed for ${mobile} (${res.status}): ${String(res.body).slice(0, 200)}`);
  }
  const csrf = csrfFromJar();
  if (!csrf) fail(`login for ${mobile} returned no csrf cookie`);
  const jar = http.cookieJar().cookiesForURL(BASE_URL);
  const access = jar[accessCookieName()];
  const accessToken = Array.isArray(access) ? access[0] : access === undefined || access === null ? '' : String(access);
  if (!accessToken) fail(`login for ${mobile} returned no access cookie (set COOKIE_SECURE=true if the API uses __Host- names)`);
  return { mobile, csrf, accessToken };
}

/**
 * Logs the current VU in once and stores the session in `sessions[__VU]` (see the note on the
 * cookie jar above). Returns the stored session.
 */
export function authenticateVu(index, ip) {
  const session = loginOrFail(index, ip);
  sessions[__VU] = session;
  return session;
}
