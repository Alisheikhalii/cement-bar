/**
 * Golden scenario 1 (GUIDELINES §3): carrier + driver registration and approval.
 *
 * Factory logs in through the UI and creates a carrier. The carrier operator is then created
 * through the same factory API the UI uses (a daily xlsx is uploaded for that carrier), logs in
 * through the UI, the driver registers through the public registration API, and the carrier
 * approves the driver in the real UI.
 */
import { expect, test } from '@playwright/test';
import { WEB_URL, browserApi, call, uiLogin, type ApiSession } from './helpers/api';
import { digitAgnostic, faText, randomDigits, uniqueSuffix } from './helpers/data';
import { registerPendingDriver, readLookups, uploadDailyFile } from './helpers/setup';

test.describe('1. carrier + driver registration and approval', () => {
  test('factory creates carrier, operator approves a newly registered driver', async ({ browser }) => {
    // Five real UI pages with on-demand compilation on the dev server (see playwright.config.ts).
    test.setTimeout(600_000);
    const suffix = uniqueSuffix();
    const carrierCode = `${String(Date.now()).slice(-6)}${randomDigits(2)}`; // 8 numeric digits
    const carrierName = `باربری E2E ${suffix}`;
    const username = `e2eop${suffix}`.slice(0, 30);
    const password = 'E2ePass@1234';

    // ── factory: real UI login + real UI carrier creation ──
    const factoryContext = await browser.newContext({ baseURL: WEB_URL });
    const factoryPage = await factoryContext.newPage();
    await uiLogin(factoryPage, 'staff', 'factory', 'Factory@1234');
    await expect(factoryPage).toHaveURL(/\/factory/);
    const factory = browserApi(factoryContext);

    await factoryPage.goto('/factory/carriers');
    await factoryPage.getByRole('button', { name: 'باربری جدید' }).click();
    const createDialog = factoryPage.getByRole('dialog');
    await createDialog.locator('#c-code').fill(carrierCode);
    await createDialog.locator('#c-name').fill(carrierName);
    await createDialog.getByRole('button', { name: 'ایجاد', exact: true }).click();
    await expect(factoryPage.getByText('با موفقیت ایجاد شد').first()).toBeVisible({ timeout: 20_000 });

    // Resolve the created id through the same list endpoint the table uses.
    const list = await call<{ items: { id: string; name: string }[] }>(
      factory,
      'GET',
      `/api/factory/carriers?q=${encodeURIComponent(carrierName)}`,
    );
    const carrier = list.items.find((c) => c.name === carrierName) ?? list.items[0];
    expect(carrier, 'created carrier must be listed').toBeTruthy();

    // ── factory: operator + the daily file path the factory UI shows ──
    await call(factory, 'POST', `/api/factory/carriers/${carrier!.id}/users`, {
      username,
      displayName: `اپراتور E2E ${suffix}`,
      password,
    });
    const fileName = `E2E-${suffix}.xlsx`;
    const upload = await uploadDailyFile(
      factory,
      { carrierId: carrier!.id, forDate: new Date().toISOString().slice(0, 10), note: 'E2E daily file' },
      fileName,
    );
    expect(upload.originalName).toBe(fileName);

    // The upload happened through the API after the page's data was fetched, so reload once.
    await factoryPage.goto('/factory/daily-files');
    // Table cells render Persian digits (GUIDELINES §6), so match the filename digit-insensitively.
    await expect(async () => {
      await factoryPage.reload();
      await expect(factoryPage.getByText(digitAgnostic(fileName)).first()).toBeVisible({ timeout: 20_000 });
    }).toPass({ timeout: 120_000 });

    // ── carrier operator: real UI login ──
    const carrierContext = await browser.newContext({ baseURL: WEB_URL });
    const carrierPage = await carrierContext.newPage();
    await uiLogin(carrierPage, 'staff', username, password);
    await expect(carrierPage).toHaveURL(/\/carrier/);
    const carrierApi = browserApi(carrierContext);

    // Driver registers through the public registration endpoint (the registration wizard posts here).
    const bunkerId = await pickBunkerLoader(carrierApi);
    const driver = await registerPendingDriver(carrier!.id, bunkerId, {
      firstName: 'آزمون',
      lastName: `راننده${faText(suffix)}`, // uniqueSuffix() is Latin; the UI localizes digits
    });

    // ── carrier: approve in the real drivers table + modal ──
    await carrierPage.goto('/carrier/drivers');
    await carrierPage.getByRole('tab', { name: 'در انتظار تأیید' }).click();
    const row = carrierPage.getByRole('row').filter({ hasText: driver.lastName }).first();
    await expect(row).toBeVisible({ timeout: 25_000 });
    await row.getByRole('button', { name: 'نمایش' }).click();
    const dialog = carrierPage.getByRole('dialog');
    await expect(dialog.getByText(`${driver.firstName} ${driver.lastName}`).first()).toBeVisible();
    await dialog.getByRole('button', { name: 'تأیید راننده' }).click();
    await expect(carrierPage.getByText('راننده تأیید شد').first()).toBeVisible({ timeout: 20_000 });

    // Server-side proof (UI hiding is never the control).
    const detail = await call<{ status: string }>(carrierApi, 'GET', `/api/carrier/drivers/${driver.id}`);
    expect(detail.status).toBe('APPROVED');
  });
});

/** The driver's vehicle loader type must match announcements later; BUNKER is seeded. */
async function pickBunkerLoader(session: ApiSession): Promise<string> {
  const lookups = await readLookups(session);
  const bunker = lookups.loaderTypes.find((l) => l.code === 'BUNKER') ?? lookups.loaderTypes[0];
  if (!bunker) throw new Error('no loader type for driver registration');
  return bunker.id;
}
