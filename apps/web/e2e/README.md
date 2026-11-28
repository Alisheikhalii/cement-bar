# E2E suite — four golden scenarios (GUIDELINES §3)

Playwright + Chromium. The suite runs against the **already-running** dev stack; it never starts
or restarts Postgres, Redis, the API or the web app.

## Required stack

```bash
docker compose -f infra/docker/compose.dev.yml up -d   # postgres :5432, redis :6379
pnpm db:migrate && pnpm db:seed                        # demo data
pnpm dev                                               # web :3000 (proxies /api → API :4000)
```

Seed credentials used by the suite: `factory / Factory@1234`, `carrier101 / Carrier@1234`,
driver `09120000001 / Driver@1234` (scenarios create their own fresh drivers instead of relying on
the driver's mutable state).

`e2e/global-setup.ts` polls `/login` and `/api/healthz` for up to 3 minutes, so a cold Next.js
first compile is tolerated. Everything else assumes the stack answers.

## Run

```bash
pnpm --filter @cb/web e2e                 # all four scenarios, serial
pnpm --filter @cb/web e2e -- --headed     # watch it
pnpm --filter @cb/web e2e -- 02-bag-day   # one file
```

Override the origin with `E2E_BASE_URL` (default `http://localhost:3000`).

## Scenarios and how they are arranged

| Spec | Scenario | Arrangement |
|---|---|---|
| `01-carrier-driver-approval.spec.ts` | Carrier + driver registration/approval | Factory UI login → carrier created in the UI → operator user + xlsx daily file through the same factory APIs the UI uses → operator UI login → driver registered via the public registration endpoint → approval in the drivers table + modal. |
| `02-bag-day.spec.ts` | Full bag day | Isolated `E2E-BAG-*` hall + one-off day with T0 ≈ 2 min ahead (server `lookups.nowTime`); TIMED announcement; driver UI login → turn → priority → lazy allocation after `priorityEndAt` (the page polls every 4 s). |
| `03-bulk-day.spec.ts` | Full bulk day | Isolated `E2E-BULK-*` hall (the seeded bulk hall is deactivated for the test because carrier group/bulk APIs bind to `firstBulkHall`), one group with a fresh driver, GROUP announcement, T0 ≈ 2 min ahead, driver UI login → head window → reserve. |
| `04-cancel-cycle.spec.ts` | Cancel cycle | Isolated BAG hall with `defaultAllocation=FREE`, T0 ≈ 2 min ahead, FREE announcement; driver UI login → reserve from the loads UI → cancel request in the reservations UI → carrier UI login → approve in the cancel queue → driver history shows the outcome and the unit's `openUnits` is restored. |

### Timing is arranged through the app's own APIs

Hall windows have **minute precision** (`HH:mm`), so tests create one-off days with a T0 that is
1–2 minutes ahead (using the server's `nowTime`, not the host clock) and wait with
`expect(...).toBeEnabled({ timeout })`. The lazy allocation/advance jobs are triggered by the normal
reads the UI performs — no database writes, no fake clock, no direct SQL. Each scenario waits at
most ~3 minutes; the whole suite is serial (`workers: 1`) because of shared hall state.

### Repeatability / isolation

* Every run uses a unique suffix for carriers, usernames, mobiles, national ids, plates, smart
  cards and announcement descriptions.
* Each queue scenario creates its own `E2E-*` hall and temporarily disables the corresponding
  seeded hall (the bag panel picks the oldest active BAG hall that has today's day; carrier bulk
  APIs bind to the oldest active BULK hall). Old `E2E-*` halls are deactivated at the start of a
  run, and both seeded halls are restored in `finally` blocks. Even after a crash the next run
  re-isolates and restores them.
* Nothing is deleted, so a run leaves inactive `E2E-*` halls and inactive bulk groups behind.

### Honest caveats / assumptions

* Scenario 1 registers the driver through `POST /auth/register-driver` (the exact endpoint the
  registration wizard submits to) instead of driving the 4-step wizard's custom Jalali date pickers.
  The user-visible steps that matter for the scenario (factory carrier creation, operator login,
  pending-driver row, approval modal) are real UI interactions.
* The daily-file fixture is a minimal ZIP-header + `[Content_Types].xml` payload that satisfies the
  server's magic-byte/OOXML checks. It is not a readable spreadsheet; the assertion targets the
  upload storage path and the factory table listing.
* Scenarios skip (with a message) when the Tehran wall clock is too close to midnight to place a
  same-day window — the driver queue only reads *today's* hall day.
* Tests must run one at a time (config enforces `workers: 1`).
* **Persian digits:** table/`KpiCard` cells render numbers and latin text with Persian digits
  (GUIDELINES §6), so assertions that read rows use `digitAgnostic()` / `faText()` from
  `helpers/data.ts` instead of raw ASCII strings.
* **Hydration:** the login form keeps its submit button disabled until React hydrates (it carries
  `data-hydrated="true"`). `uiLogin()` waits for that attribute, because clicking earlier performs a
  native GET submit and would put the password in the URL.
* **Slow dev builds:** the config runs against `next dev` with on-demand compilation, so the suite
  uses large per-test and action timeouts (900 s / 60 s). On CI, run it against a production build to
  cut this down. One scenario may take 3–5 minutes on a low-CPU machine.
* **Local browser fallback:** `playwright.config.ts` uses an already-installed Chromium
  (`PLAYWRIGHT_CHROMIUM_EXECUTABLE`, else `%LOCALAPPDATA%/ms-playwright/chromium-1208`) when the
  CDN cannot be reached. CI uses `pnpm exec playwright install chromium` as usual.

### Latest verification

Run on 2026-11-29 against the local dev stack (Windows 10, Docker Desktop, built API + `next dev`):
all four golden scenarios pass (`pnpm --filter @cb/web e2e`, serial). The `queue-bulk` AC-4
integration test (not part of this suite) has a separate pre-existing intermittent failure tracked
as DECISIONS P4-8.
