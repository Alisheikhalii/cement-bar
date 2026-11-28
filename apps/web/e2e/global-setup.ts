/**
 * Waits for the already-running dev stack. This config deliberately has no `webServer`, so a
 * cold Next.js first compile can take a couple of minutes; poll instead of failing instantly.
 * It never starts or restarts anything (orchestrator owns the stack).
 */
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3000';

async function waitFor(url: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let last = 'no response';
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(5_000) });
      if (res.ok) return;
      last = `HTTP ${res.status}`;
    } catch (e) {
      last = e instanceof Error ? e.message : String(e);
    }
    await new Promise((r) => setTimeout(r, 2_000));
  }
  throw new Error(`E2E stack is not ready at ${url} (${last}). Start the dev stack first — see e2e/README.md.`);
}

export default async function globalSetup(): Promise<void> {
  await waitFor(`${BASE}/login`, 180_000);
  // The API answer goes through the Next.js /api proxy, which is exactly what the browser uses.
  await waitFor(`${BASE}/api/healthz`, 180_000);
}
