/**
 * API/session helpers for the E2E suite.
 *
 * All API traffic goes through the web origin (`/api/*`) exactly like the browser, so the
 * SameSite=strict cookies set by the API work for both UI and background setup calls.
 * Unsafe requests echo the readable `csrf` cookie in `X-CSRF` (double submit — apps/web/src/lib/api.ts).
 * Playwright's request contexts send no `Origin` header, which the API's CSRF guard allows.
 */
import {
  expect,
  request,
  type APIRequestContext,
  type BrowserContext,
  type Page,
} from '@playwright/test';

export const WEB_URL = process.env.E2E_BASE_URL ?? 'http://localhost:3000';

export interface ApiSession {
  ctx: APIRequestContext;
  /** Read the current CSRF token (browser contexts rotate cookies on refresh; always read fresh). */
  csrf: () => Promise<string>;
}

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

function csrfFrom(cookies: { name: string; value: string }[]): string {
  const c = cookies.find((x) => x.name === 'csrf');
  if (!c) throw new Error('csrf cookie is missing — login did not complete');
  return c.value;
}

/** Log in through the API (used for factory/carrier setup contexts). */
export async function loginApi(identifier: string, password: string): Promise<ApiSession> {
  const ctx = await request.newContext({ baseURL: WEB_URL });
  const res = await ctx.post(`${WEB_URL}/api/auth/login`, { data: { identifier, password } });
  if (!res.ok()) throw new Error(`api login "${identifier}" failed: ${res.status()} ${await res.text()}`);
  return { ctx, csrf: async () => csrfFrom((await ctx.storageState()).cookies) };
}

/**
 * Wrap a browser context that already logged in through the real UI. Its `request` shares the
 * context's cookies, so role-scoped API assertions need no second login (and no rate-limit hit).
 */
export function browserApi(context: BrowserContext): ApiSession {
  return {
    ctx: context.request,
    csrf: async () => csrfFrom(await context.cookies()),
  };
}

/** JSON request. Throws with method/path/status/body on non-2xx. */
export async function call<T = unknown>(
  session: ApiSession,
  method: Method,
  path: string,
  data?: unknown,
): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (method !== 'GET') headers['X-CSRF'] = await session.csrf();
  const res = await session.ctx.fetch(`${WEB_URL}${path}`, {
    method,
    headers,
    ...(data === undefined ? {} : { data }),
  });
  const text = await res.text();
  if (!res.ok()) throw new Error(`${method} ${path} -> ${res.status()}: ${text.slice(0, 800)}`);
  return (text ? JSON.parse(text) : undefined) as T;
}

/** Unauthenticated POST (public endpoints such as register-driver / login). */
export async function publicPost<T = unknown>(path: string, data: unknown): Promise<T> {
  const ctx = await request.newContext({ baseURL: WEB_URL });
  try {
    const res = await ctx.post(`${WEB_URL}${path}`, { data });
    const text = await res.text();
    if (!res.ok()) throw new Error(`POST ${path} -> ${res.status()}: ${text.slice(0, 800)}`);
    return (text ? JSON.parse(text) : undefined) as T;
  } finally {
    await ctx.dispose();
  }
}

export interface MultipartFile {
  name: string;
  mimeType: string;
  buffer: Buffer;
}

/** multipart/form-data POST (daily file upload). */
export async function uploadMultipart<T = unknown>(
  session: ApiSession,
  path: string,
  fields: Record<string, string | undefined>,
  file: MultipartFile,
): Promise<T> {
  const multipart: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) multipart[k] = v;
  multipart.file = file;
  const res = await session.ctx.post(`${WEB_URL}${path}`, {
    headers: { Accept: 'application/json', 'X-CSRF': await session.csrf() },
    multipart: multipart as never,
  });
  const text = await res.text();
  if (!res.ok()) throw new Error(`POST ${path} (multipart) -> ${res.status()}: ${text.slice(0, 800)}`);
  return (text ? JSON.parse(text) : undefined) as T;
}

/**
 * Real login UI. The driver tab normalises the mobile; the staff tab accepts usernames.
 * Waits until the app leaves /login (role home redirect).
 */
export async function uiLogin(
  page: Page,
  role: 'staff' | 'driver',
  identifier: string,
  password: string,
): Promise<void> {
  await page.goto('/login');
  // The form stays disabled until React hydrates (see LoginForm); clicking earlier would perform a
  // native GET submit and leak the password into the URL. The attribute is set after hydration.
  await page.locator('form[data-hydrated="true"]').waitFor({ timeout: 120_000 });
  if (role === 'driver') await page.getByRole('tab', { name: 'راننده' }).click();
  await page.locator('#identifier').fill(identifier);
  await page.locator('#password').fill(password);
  // force: the Next.js dev overlay can keep the button "unstable" on a slow machine.
  await page.locator('form').getByRole('button', { name: 'ورود', exact: true }).click({ timeout: 60_000, force: true });
  await expect(page).not.toHaveURL(/\/login/, { timeout: 60_000 });
}
