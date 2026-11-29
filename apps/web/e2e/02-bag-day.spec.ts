/**
 * Golden scenario 2 (GUIDELINES §3): a full bag day.
 *
 * Arranged through the app's own APIs: the factory creates an isolated `E2E-*` BAG hall and a
 * one-off day whose T0 is ~1–2 minutes ahead (server minute precision does not allow seconds).
 * The carrier publishes a TIMED load, a freshly approved driver logs in through the UI, registers
 * a turn, picks the load as a priority, and the page's 4s poll triggers the lazy allocation job
 * once the priority window closes. The result is asserted in the UI and in the driver API.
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
  findSeedBagHall,
  readLookups,
  setHallActive,
} from './helpers/setup';

const BAG_LOADER = 'BUNKER';

test.describe('2. full bag day', () => {
  test('turn registration → three-priority selection → allocation result', async ({ browser }) => {
    test.setTimeout(360_000);
    const suffix = uniqueSuffix();
    const factory = await loginApi('factory', 'Factory@1234');
    const carrier = await loginApi('carrier101', 'Carrier@1234');

    // Isolation: old E2E bag halls still carry a finished day today and would be picked first.
    // The seeded bag hall is also disabled for the duration so `bagHallAndDay` deterministically
    // returns the isolated hall (it is restored in the finally block).
    await deactivateE2eHalls(factory, 'BAG');
    const seedHall = await findSeedBagHall(factory);
    if (seedHall?.active) await setHallActive(factory, seedHall.id, false);

    const hall = await createHall(factory, {
      title: `E2E-BAG-${suffix}`,
      category: 'BAG',
      defaultAllocation: 'TIMED',
    });

    try {
      const lookups = await readLookups(carrier);
      const t0 = addMinutesHHmm(lookups.nowTime, 2);
      const priorityEnd = addMinutesHHmm(lookups.nowTime, 4);
      const hallEnd = '23:59';
      test.skip(
        !t0 || !priorityEnd || priorityEnd >= hallEnd,
        'Tehran local time is too close to midnight to arrange a same-day bag window; rerun earlier.',
      );

      const day = await createDay(factory, hall.id, {
        date: lookups.today,
        t0: t0!,
        priorityEnd: priorityEnd!,
        hallEnd,
      });

      const carrierId = await currentCarrierId(carrier);
      const loader = lookups.loaderTypes.find((l) => l.code === BAG_LOADER) ?? lookups.loaderTypes[0]!;
      const driver = await createApprovedDriver(carrier, carrierId, loader.id, {
        firstName: 'آزمون',
        lastName: `کیسه${suffix}`,
      });

      // Announcement must be created AFTER the day exists so hallDayId is linked.
      const announcement = await createAnnouncement(
        carrier,
        announcementBody(lookups, { hallId: hall.id, category: 'BAG', allocation: 'TIMED', truckCount: 2 }),
      );

      // ── driver: real UI login ──
      const driverContext = await browser.newContext({ baseURL: WEB_URL });
      const page = await driverContext.newPage();
      await uiLogin(page, 'driver', driver.mobile, driver.password);
      await expect(page).toHaveURL(/\/driver/);
      const driverApi = browserApi(driverContext);

      await page.goto('/driver/bag-hall');
      await expect(page.getByText(hall.title).first()).toBeVisible({ timeout: 25_000 });

      // ── step 1: register turn (only enabled after T0) ──
      const t0At = Date.parse(day.t0At);
      const registerBtn = page.getByRole('button', { name: 'ثبت نوبت من' });
      await expect(registerBtn).toBeEnabled({ timeout: Math.max(30_000, t0At - Date.now() + 45_000) });
      await registerBtn.click();
      await expect(page.getByText('شماره نوبت').first()).toBeVisible({ timeout: 20_000 });

      // The toast can appear a moment before the API read sees the committed turn; retry briefly.
      await expect(async () => {
        const bag = await call<{ turn: { turnNo: number } | null }>(driverApi, 'GET', '/api/driver/bag');
        expect(bag.turn?.turnNo).toBeGreaterThan(0);
      }).toPass({ timeout: 30_000 });

      // ── step 2: choose up to three priorities (only one compatible load exists here) ──
      const prioritySelect = page.getByRole('combobox', { name: 'افزودن بار به اولویت‌ها' });
      await expect(prioritySelect).toBeVisible({ timeout: 25_000 });
      await prioritySelect.click();
      await page.getByRole('option').filter({ hasText: 'شیراز' }).first().click();
      await page.getByRole('button', { name: 'ذخیره اولویت‌ها' }).click();
      await expect(page.getByText('اولویت‌های شما ذخیره شد').first()).toBeVisible({ timeout: 20_000 });

      // ── allocation: lazy job runs on the first GET after priorityEndAt ──
      const priorityEndAt = Date.parse(day.priorityEndAt!);
      await expect(page.getByText('برای شما بار تخصیص یافت').first()).toBeVisible({
        timeout: Math.max(30_000, priorityEndAt - Date.now() + 60_000),
      });
      await expect(page.getByText('شماره مجوز').first()).toBeVisible();

      // Server-side proof: the assignment belongs to this announcement.
      const result = await call<{
        result: { status: string; assignment: { announcementId: string; permitNo: number } | null } | null;
      }>(driverApi, 'GET', '/api/driver/bag');
      expect(result.result?.status).toBe('ALLOCATED');
      expect(result.result?.assignment?.announcementId).toBe(announcement.id);
      expect(result.result?.assignment?.permitNo).toBeGreaterThan(0);

      // The reservation is visible through the normal driver reads as well.
      const reservations = await call<{ announcementId: string; status: string; source: string }[]>(
        driverApi,
        'GET',
        '/api/driver/reservations?view=active',
      );
      const mine = reservations.find((r) => r.announcementId === announcement.id);
      expect(mine?.status).toBe('RESERVED');
      expect(mine?.source).toBe('TIMED');
    } finally {
      // Make sure a failed run cannot leave an active E2E bag hall with a finished day.
      await setHallActive(factory, hall.id, false).catch(() => undefined);
      if (seedHall) await setHallActive(factory, seedHall.id, true).catch(() => undefined);
    }
  });
});
