/**
 * Playwright E2E configuration (Phase 4, GUIDELINES §3 golden scenarios).
 *
 * REQUIRED STACK (this config does NOT start anything — see e2e/README.md):
 *   - docker compose -f infra/docker/compose.dev.yml up -d   (Postgres + Redis)
 *   - pnpm db:migrate && pnpm db:seed                        (demo data)
 *   - pnpm dev                                               (web :3000 proxies /api to API :4000)
 *
 * RUN:  pnpm --filter @cb/web e2e
 *       (or, from apps/web: pnpm exec playwright test [--headed])
 *
 * The suite is intentionally serial (workers: 1): the bag/bulk scenarios wait on
 * minute-precision hall windows and create an isolated `E2E-*` hall per run, so tests
 * must not race each other. globalSetup only waits for the stack to answer.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig, devices } from '@playwright/test';

export const E2E_BASE_URL = process.env.E2E_BASE_URL ?? 'http://localhost:3000';

/**
 * This machine cannot download Playwright browsers (the CDN is unreachable), so when
 * PLAYWRIGHT_CHROMIUM_EXECUTABLE or an already-installed local Chromium is available, use it
 * instead of the revision Playwright expects. `pnpm exec playwright install` remains the normal
 * way to provision browsers (CI does it); this is only a local fallback.
 */
function localChromium(): string | undefined {
  const explicit = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
  if (explicit && existsSync(explicit)) return explicit;
  const root = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'ms-playwright') : undefined;
  if (!root) return undefined;
  const candidates = [
    'chromium-1208/chrome-win64/chrome.exe',
    'chromium-1208/chrome-win/chrome.exe',
  ];
  return candidates.map((c) => join(root, c)).find((p) => existsSync(p));
}

const executablePath = localChromium();

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  // Bag day: setup + wait for T0 (<=2 min) + wait for priority window end (2 min) + allocation.
  // Generous because the dev build compiles routes on demand on a low-CPU machine.
  timeout: 900_000,
  expect: { timeout: 20_000 },
  retries: process.env.CI ? 1 : 0,
  reporter: [['list']],
  globalSetup: './e2e/global-setup.ts',
  outputDir: './test-results',
  use: {
    baseURL: E2E_BASE_URL,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    actionTimeout: 60_000,
    navigationTimeout: 60_000,
    locale: 'fa-IR',
    viewport: { width: 1366, height: 900 },
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], ...(executablePath ? { launchOptions: { executablePath } } : {}) },
    },
  ],
});
