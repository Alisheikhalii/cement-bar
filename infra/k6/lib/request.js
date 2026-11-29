/**
 * Thin request wrappers that tag reads/writes (for p95 thresholds) and count failure classes.
 * Expected statuses are explicit so a deliberate 409 (storm loser) is not an error, while 5xx,
 * 429 and other unexpected statuses always fail the run.
 */
import http from 'k6/http';
import { Counter } from 'k6/metrics';
import { BASE_URL } from './config.js';
import { readHeaders, writeHeaders } from './identity.js';

export const http5xx = new Counter('http_5xx');
export const unexpectedStatus = new Counter('unexpected_status');
export const reserveSuccess = new Counter('reserve_success');
export const reserveConflict = new Counter('reserve_conflict');

export function record(res, expected, label) {
  if (res.status >= 500) http5xx.add(1, { label });
  if (!expected.includes(res.status)) unexpectedStatus.add(1, { label });
}

/** `vu` echoes the VU's stored access cookie (see identity.js); omit it for setup/teardown calls. */
export function apiGet(path, ip, tags = {}, vu) {
  return http.get(`${BASE_URL}${path}`, {
    headers: readHeaders(ip, vu),
    tags: { type: 'read', ...tags },
  });
}

export function apiPost(path, body, ip, csrf, tags = {}, responseCallback, vu) {
  const params = {
    headers: writeHeaders(ip, csrf, vu),
    tags: { type: 'write', ...tags },
  };
  if (responseCallback) params.responseCallback = responseCallback;
  return http.post(`${BASE_URL}${path}`, JSON.stringify(body), params);
}

export function apiPut(path, body, ip, csrf, tags = {}, vu) {
  return http.put(`${BASE_URL}${path}`, JSON.stringify(body), {
    headers: writeHeaders(ip, csrf, vu),
    tags: { type: 'write', ...tags },
  });
}
