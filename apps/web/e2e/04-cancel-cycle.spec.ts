/**
 * Golden scenario 4 (GUIDELINES §3): cancel cycle.
 *
 * A freshly approved driver logs in through the UI, reserves a FREE unit after the isolated
 * hall day opens, requests cancellation in the UI; the carrier approves it in the real cancel
 * queue; the driver sees the outcome in history. The unit returning to the pool is verified
 * through the driver's load detail endpoint (`openUnits` restored).
 */
import { expect, test } from '@playwright/test';
import { WEB_URL, browserApi, call, loginApi, uiLogin } from './helpers/api';
import { addMinutesHHmm, faDigits, uniqueSuffix, waitUntil } from './helpers/data';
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

interface ReservationDto {
  id: string;
  permitNo: number;
  status: string;
  announcementId: string;
  cancelRequest: { status: string } | null;
}

test.describe('4. cancel cycle', () => {
  test('driver reserves → asks to cancel → carrier approves → unit returns to the pool', async ({ browser }) => {
    test.setTimeout(300_000);
    const suffix = uniqueSuffix();
    const factory = await loginApi('factory', 'Factory@1234');
    const carrier = await loginApi('carrier101', 'Carrier@1234');

    await deactivateE2eHalls(factory, 'BAG');
    const seedHall = await findSeedBagHall(factory);
    if (seedHall?.active) await setHallActive(factory, seedHall.id, false);

    // defaultAllocation FREE keeps this day independent from the bag priority window.
    const hall = await createHall(factory, {
      title: `E2E-CANCEL-${suffix}`,
      category: 'BAG',
      defaultAllocation: 'FREE',
    });

    try {
      const lookups = await readLookups(carrier);
      const carrierId = await currentCarrierId(carrier);
      const loader = lookups.loaderTypes.find((l) => l.code === 'BUNKER') ?? lookups.loaderTypes[0]!;
      const driver = await createApprovedDriver(carrier, carrierId, loader.id, {
        firstName: 'آزمون',
        lastName: `لغو${suffix}`,
      });

      const t0 = addMinutesHHmm(lookups.nowTime, 2);
      const hallEnd = '23:59';
      test.skip(!t0 || t0 >= hallEnd, 'Tehran local time is too close to midnight to arrange a same-day hall day.');

      const day = await createDay(factory, hall.id, { date: lookups.today, t0: t0!, hallEnd });
      const announcement = await createAnnouncement(
        carrier,
        announcementBody(lookups, { hallId: hall.id, category: 'BAG', allocation: 'FREE', truckCount: 2 }),
      );

      // ── driver: real UI login, then reserve a FREE unit after T0 ──
      const driverContext = await browser.newContext({ baseURL: WEB_URL });
      const driverPage = await driverContext.newPage();
      await uiLogin(driverPage, 'driver', driver.mobile, driver.password);
      await expect(driverPage).toHaveURL(/\/driver/);
      const driverApi = browserApi(driverContext);

      await waitUntil(Date.parse(day.t0At), 3_000); // hall day becomes OPEN on the next read
      await driverPage.goto('/driver/loads');
      await driverPage.getByRole('button').filter({ hasText: 'شیراز' }).first().click();
      // Target our FREE announcement by its reference + allocation badge (other loads may exist today).
      const loadCard = driverPage
        .locator('article')
        .filter({ hasText: `#${faDigits(announcement.number)}` })
        .filter({ hasText: 'آزاد' })
        .first();
      await expect(loadCard).toBeVisible({ timeout: 30_000 });
      await loadCard.getByRole('button', { name: 'جزئیات و رزرو' }).click();
      const reserveDialog = driverPage.getByRole('dialog');
      const reserveBtn = reserveDialog.getByRole('button', { name: 'رزرو یک واحد آزاد' });
      await expect(reserveBtn).toBeEnabled({ timeout: 30_000 });
      await reserveBtn.click();
      await expect(driverPage.getByText(/رزرو ثبت شد/).first()).toBeVisible({ timeout: 20_000 });

      const active = await call<ReservationDto[]>(driverApi, 'GET', '/api/driver/reservations?view=active');
      const reservation = active.find((r) => r.announcementId === announcement.id);
      expect(reservation, 'reservation must be active').toBeTruthy();
      expect(reservation!.status).toBe('RESERVED');

      // ── driver: request cancellation through the reservations UI ──
      await driverPage.goto('/driver/reservations');
      const permitCard = driverPage.locator('article').filter({ hasText: faDigits(reservation!.permitNo) }).first();
      await expect(permitCard).toBeVisible({ timeout: 20_000 });
      await permitCard.getByRole('button', { name: 'درخواست لغو' }).click();
      await driverPage.locator('#cancel-reason').fill('E2E cancel cycle');
      await driverPage.getByRole('button', { name: 'ارسال درخواست لغو' }).click();
      await expect(driverPage.getByText('درخواست لغو برای باربری ارسال شد').first()).toBeVisible({ timeout: 20_000 });

      // ── carrier: real UI login + approval in the cancel queue ──
      const carrierContext = await browser.newContext({ baseURL: WEB_URL });
      const carrierPage = await carrierContext.newPage();
      await uiLogin(carrierPage, 'staff', 'carrier101', 'Carrier@1234');
      await expect(carrierPage).toHaveURL(/\/carrier/);
      await carrierPage.goto('/carrier/cancel-requests');
      const row = carrierPage.getByRole('row').filter({ hasText: driver.lastName }).first();
      await expect(row).toBeVisible({ timeout: 25_000 });
      await row.getByRole('button', { name: 'تأیید', exact: true }).click();
      const decisionDialog = carrierPage.getByRole('dialog');
      await decisionDialog.getByRole('button', { name: 'تأیید', exact: true }).click();
      await expect(carrierPage.getByText('درخواست لغو تأیید شد').first()).toBeVisible({ timeout: 20_000 });

      // ── server-side outcome: cancelled + cancel request approved + unit back in the pool ──
      const history = await call<ReservationDto[]>(driverApi, 'GET', '/api/driver/reservations?view=history');
      const decided = history.find((r) => r.id === reservation!.id);
      expect(decided?.status).toBe('CANCELLED');
      expect(decided?.cancelRequest?.status).toBe('APPROVED');

      const load = await call<{ openUnits: number; totalUnits: number }>(
        driverApi,
        'GET',
        `/api/driver/loads/${announcement.id}`,
      );
      expect(load.totalUnits).toBe(2);
      expect(load.openUnits).toBe(2);

      // ── driver sees the outcome in the history tab ──
      await driverPage.goto('/driver/reservations');
      await driverPage.getByRole('tab', { name: 'سوابق' }).click();
      const historyCard = driverPage.locator('article').filter({ hasText: faDigits(reservation!.permitNo) }).first();
      await expect(historyCard).toBeVisible({ timeout: 20_000 });
      await expect(historyCard.getByText('لغو شده')).toBeVisible();
      await expect(historyCard.getByText('تأیید شده')).toBeVisible();
    } finally {
      await setHallActive(factory, hall.id, false).catch(() => undefined);
      if (seedHall) await setHallActive(factory, seedHall.id, true).catch(() => undefined);
    }
  });
});
