/**
 * Golden scenario 3 (GUIDELINES §3): a full bulk day.
 *
 * Arranged through the app's own APIs. Because carrier group/bulk APIs bind to `firstBulkHall`,
 * this scenario temporarily deactivates the seeded bulk hall, creates an isolated `E2E-BULK-*`
 * hall, one group containing a freshly approved driver, a one-off day with T0 ~2 minutes ahead,
 * and a GROUP announcement. The driver logs in through the UI, waits for its head window, and
 * reserves the group's load; the unit state is verified through the driver API.
 */
import { expect, test } from '@playwright/test';
import { WEB_URL, browserApi, call, loginApi, uiLogin } from './helpers/api';
import { addMinutesHHmm, uniqueSuffix } from './helpers/data';
import {
  announcementBody,
  createAnnouncement,
  createApprovedDriver,
  createDay,
  createHall,
  currentCarrierId,
  deactivateE2eHalls,
  findSeedBulkHall,
  readLookups,
  setHallActive,
} from './helpers/setup';

test.describe('3. full bulk day', () => {
  test('group rotation window → driver reserves its group load', async ({ browser }) => {
    test.setTimeout(300_000);
    const suffix = uniqueSuffix();
    const factory = await loginApi('factory', 'Factory@1234');
    const carrier = await loginApi('carrier101', 'Carrier@1234');

    // `firstBulkHall` (used by group creation, bulk live and the driver panel) is the oldest
    // ACTIVE bulk hall, so isolate the seeded one for the duration of this test.
    await deactivateE2eHalls(factory, 'BULK');
    const seedHall = await findSeedBulkHall(factory);
    if (seedHall?.active) await setHallActive(factory, seedHall.id, false);

    const hall = await createHall(factory, {
      title: `E2E-BULK-${suffix}`,
      category: 'BULK',
      defaultAllocation: 'GROUP',
    });

    try {
      const lookups = await readLookups(carrier);
      const carrierId = await currentCarrierId(carrier);
      const loader = lookups.loaderTypes.find((l) => l.code === 'BUNKER') ?? lookups.loaderTypes[0]!;

      const driver = await createApprovedDriver(carrier, carrierId, loader.id, {
        firstName: 'آزمون',
        lastName: `فله${suffix}`,
      });

      // The driver must be a group member for today (applyNow requires a reason).
      const group = await call<{ id: string; title: string }>(carrier, 'POST', '/api/carrier/groups', {
        title: `E2E group ${suffix}`,
      });
      await call(carrier, 'PUT', `/api/carrier/groups/${group.id}/members`, {
        driverIds: [driver.id],
        applyNow: true,
        reason: 'E2E bulk scenario setup',
      });

      const t0 = addMinutesHHmm(lookups.nowTime, 2);
      const hallEnd = '23:59';
      test.skip(!t0 || t0 >= hallEnd, 'Tehran local time is too close to midnight to arrange a same-day bulk window.');

      const day = await createDay(factory, hall.id, { date: lookups.today, t0: t0!, hallEnd });

      // Announcement after the day so the unit is linked to today's hall day.
      const announcement = await createAnnouncement(
        carrier,
        announcementBody(lookups, { hallId: hall.id, category: 'BULK', allocation: 'GROUP', truckCount: 2 }),
      );

      // ── driver: real UI login ──
      const driverContext = await browser.newContext({ baseURL: WEB_URL });
      const page = await driverContext.newPage();
      await uiLogin(page, 'driver', driver.mobile, driver.password);
      await expect(page).toHaveURL(/\/driver/);
      const driverApi = browserApi(driverContext);

      await page.goto('/driver/bulk-hall');
      // The bulk panel does not print the hall title, but it does show the driver's group
      // (from the lazily-created bulk-day snapshot), which proves the isolated hall is in use.
      await expect(page.getByText('گروه من').first()).toBeVisible({ timeout: 25_000 });
      await expect(page.getByText(group.title).first()).toBeVisible({ timeout: 25_000 });

      // The head window opens lazily on the first state read at/after T0 (10-minute default window).
      const t0At = Date.parse(day.t0At);
      const reserveBtn = page.getByRole('button', { name: 'رزرو این بار' }).first();
      await expect(reserveBtn).toBeEnabled({ timeout: Math.max(60_000, t0At - Date.now() + 90_000) });

      // Window state before reserving (after the reservation the head window auto-closes as ALL_RESERVED).
      const bulk = await call<{
        window: { isMine: boolean; groupTitle: string } | null;
        myGroup: { title: string; role: string } | null;
        canReserveNow: boolean;
      }>(driverApi, 'GET', '/api/driver/bulk');
      expect(bulk.myGroup?.title).toBe(group.title);
      expect(bulk.window?.isMine).toBe(true);
      expect(bulk.canReserveNow).toBe(true);

      await reserveBtn.click();
      await expect(page.getByText(/رزرو انجام شد/).first()).toBeVisible({ timeout: 20_000 });
      await expect(page.getByText('رزرو شما').first()).toBeVisible({ timeout: 20_000 });

      // Server-side proof: the active reservation is GROUP and belongs to this announcement.
      const reservations = await call<
        { announcementId: string; status: string; source: string; hallId: string }[]
      >(driverApi, 'GET', '/api/driver/reservations?view=active');
      const mine = reservations.find((r) => r.announcementId === announcement.id);
      expect(mine?.status).toBe('RESERVED');
      expect(mine?.source).toBe('GROUP');
      expect(mine?.hallId).toBe(hall.id);
    } finally {
      // Restore the seeded hall and retire the isolated one (repeated runs rely on this).
      await setHallActive(factory, hall.id, false).catch(() => undefined);
      if (seedHall) await setHallActive(factory, seedHall.id, true).catch(() => undefined);
    }
  });
});
