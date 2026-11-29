/**
 * Stack mutation helpers used only for arranging the four golden scenarios.
 *
 * Design notes (also in e2e/README.md):
 *  - Timing-dependent scenarios cannot wait real hours, so each run creates an isolated hall
 *    (`E2E-*`) and a one-off hall day with a T0 a couple of minutes ahead (server `nowTime`).
 *  - Repeated runs stay green by deactivating old `E2E-*` halls first and using fresh drivers,
 *    carriers and announcements. The seeded bulk hall is deactivated only during the bulk
 *    scenario (because carrier group/bulk-allocation APIs bind to `firstBulkHall`) and is
 *    restored in a `finally` block.
 *  - No direct database access is used anywhere in the suite.
 */
import type { ApiSession } from './api';
import { call, publicPost, uploadMultipart } from './api';
import {
  XLSX_MIME,
  futureIso,
  randomDigits,
  tinyXlsxBuffer,
  uniqueNationalId,
  uniquePlate,
  uniqueSuffix,
  uniqueSmartCard,
  uniqueMobile,
} from './data';

export interface HallDto {
  id: string;
  title: string;
  category: 'BAG' | 'BULK';
  defaultAllocation: string;
  active: boolean;
}

export interface HallDayDto {
  id: string;
  date: string;
  t0At: string;
  priorityEndAt: string | null;
  hallEndAt: string;
  status: string;
}

export interface Lookups {
  today: string;
  nowTime: string;
  halls: { id: string; title: string; category: string; defaultAllocation: string }[];
  products: { id: string; title: string }[];
  packagingTypes: { id: string; title: string; category: string }[];
  loaderTypes: { id: string; title: string; code: string }[];
  destinations: { id: string; title: string; cityId: number }[];
  loadingLocations: { id: string; name: string; shared: boolean }[];
}

export interface DriverRecord {
  id: string;
  mobile: string;
  password: string;
  firstName: string;
  lastName: string;
  nationalId: string;
  loaderTypeId: string;
}

export interface AnnouncementRecord {
  id: string;
  number: number;
}

const BIRTH_CITY_NEYRiz = 1701; // seed city id: province 17 * 100 + 0 + 1

// ───────── halls / days ─────────
export function listHalls(session: ApiSession): Promise<HallDto[]> {
  return call<HallDto[]>(session, 'GET', '/api/factory/halls');
}

export function setHallActive(session: ApiSession, hallId: string, active: boolean): Promise<HallDto> {
  return call<HallDto>(session, 'PATCH', `/api/factory/halls/${hallId}`, { active });
}

export function createHall(
  session: ApiSession,
  input: { title: string; category: 'BAG' | 'BULK'; defaultAllocation: string },
): Promise<HallDto> {
  return call<HallDto>(session, 'POST', '/api/factory/halls', { ...input, active: true });
}

export function createDay(
  session: ApiSession,
  hallId: string,
  body: { date: string; t0: string; priorityEnd?: string; hallEnd: string },
): Promise<HallDayDto> {
  return call<HallDayDto>(session, 'POST', `/api/factory/halls/${hallId}/days`, body);
}

/** Deactivate every leftover hall from a previous E2E run (they still hold a finished day). */
export async function deactivateE2eHalls(session: ApiSession, category?: 'BAG' | 'BULK'): Promise<void> {
  const halls = await listHalls(session);
  for (const hall of halls) {
    if (hall.title.startsWith('E2E-') && (!category || hall.category === category) && hall.active) {
      await setHallActive(session, hall.id, false);
    }
  }
}

/** Seed hall used by the default bulk APIs (`firstBulkHall` = oldest active BULK hall). */
export async function findSeedBulkHall(session: ApiSession): Promise<HallDto | undefined> {
  return (await listHalls(session)).find((h) => h.category === 'BULK' && h.title === 'سالن فله');
}

/** Seed bag hall (`bagHallAndDay` picks the oldest active BAG hall that has today's day). */
export async function findSeedBagHall(session: ApiSession): Promise<HallDto | undefined> {
  return (await listHalls(session)).find((h) => h.category === 'BAG' && h.title === 'سالن کیسه‌ای');
}

// ───────── lookups / carrier ─────────
export async function currentCarrierId(session: ApiSession): Promise<string> {
  const me = await call<{ carrier: { id: string } | null }>(session, 'GET', '/api/auth/me');
  if (!me.carrier?.id) throw new Error('session is not a carrier operator');
  return me.carrier.id;
}

export function readLookups(session: ApiSession): Promise<Lookups> {
  return call<Lookups>(session, 'GET', '/api/carrier/announcements/lookups');
}

// ───────── drivers ─────────
export async function registerPendingDriver(
  carrierId: string,
  loaderTypeId: string,
  opts: { firstName?: string; lastName?: string } = {},
): Promise<DriverRecord> {
  const suffix = uniqueSuffix();
  const firstName = opts.firstName ?? 'آزمون';
  const lastName = opts.lastName ?? `راننده${suffix}`;
  const mobile = uniqueMobile();
  const password = 'E2eDriver@123';
  const nationalId = uniqueNationalId();
  const smartCardNo = uniqueSmartCard();
  const plate = uniquePlate(Number(randomDigits(4)));

  const res = await publicPost<{ id: string; status: string }>('/api/auth/register-driver', {
    mobile,
    password,
    firstName,
    lastName,
    nationalId,
    licenseNo: `LIC-${randomDigits(6)}`,
    licenseIssueDate: '2018-01-01',
    birthCityId: BIRTH_CITY_NEYRiz,
    healthCardExpiry: futureIso(500),
    carrierId,
    vehicle: {
      smartCardNo,
      plate,
      loaderTypeId,
      smartCardExpiry: futureIso(500),
      inspectionExpiry: futureIso(500),
    },
  });
  return { id: res.id, mobile, password, firstName, lastName, nationalId, loaderTypeId };
}

export async function approveDriver(carrierSession: ApiSession, driverId: string): Promise<void> {
  await call(carrierSession, 'POST', `/api/carrier/drivers/${driverId}/decision`, { decision: 'APPROVE' });
}

/** Register + carrier approval (both API). The driver then logs in through the real UI. */
export async function createApprovedDriver(
  carrierSession: ApiSession,
  carrierId: string,
  loaderTypeId: string,
  opts: { firstName?: string; lastName?: string } = {},
): Promise<DriverRecord> {
  const driver = await registerPendingDriver(carrierId, loaderTypeId, opts);
  await approveDriver(carrierSession, driver.id);
  return driver;
}

// ───────── announcements ─────────
export function announcementBody(
  lookups: Lookups,
  opts: {
    hallId: string;
    category: 'BAG' | 'BULK';
    allocation: 'TIMED' | 'GROUP' | 'FREE';
    destinationTitle?: string;
    truckCount?: number;
  },
): Record<string, unknown> {
  const loader = lookups.loaderTypes.find((l) => l.code === 'BUNKER') ?? lookups.loaderTypes[0];
  const packaging = lookups.packagingTypes.find((p) => p.category === opts.category);
  const destination =
    lookups.destinations.find((d) => d.title === (opts.destinationTitle ?? 'شیراز')) ??
    lookups.destinations[0];
  const location = lookups.loadingLocations.find((l) => l.shared) ?? lookups.loadingLocations[0];
  const product = lookups.products[0];
  if (!loader || !packaging || !destination || !location || !product) {
    throw new Error('carrier lookups are incomplete (seed not applied?)');
  }
  return {
    announceDate: lookups.today,
    announceTime: lookups.nowTime,
    hallId: opts.hallId,
    productId: product.id,
    packagingTypeId: packaging.id,
    cargoValue: 0,
    loadingLocationId: location.id,
    loaderTypeId: loader.id,
    truckCount: opts.truckCount ?? 2,
    weightFromKg: 25_000,
    weightToKg: 30_000,
    destFareType: 'نقدی',
    fareCalc: 'PER_TRUCK',
    farePerTruck: 5_000_000,
    destCityId: destination.cityId,
    destinationId: destination.id,
    description: `E2E ${opts.category} load`,
    allocation: opts.allocation,
    isFreeOutsideDestinations: false,
    extra: {},
  };
}

export function createAnnouncement(
  carrierSession: ApiSession,
  body: Record<string, unknown>,
): Promise<AnnouncementRecord> {
  return call<AnnouncementRecord>(carrierSession, 'POST', '/api/carrier/announcements', body);
}

// ───────── daily files (scenario 1) ─────────
export function uploadDailyFile(
  factorySession: ApiSession,
  fields: { carrierId: string; forDate: string; note?: string },
  fileName: string,
): Promise<{ id: string; originalName: string; carrierId: string }> {
  return uploadMultipart(
    factorySession,
    '/api/factory/daily-files',
    { carrierId: fields.carrierId, forDate: fields.forDate, note: fields.note },
    { name: fileName, mimeType: XLSX_MIME, buffer: tinyXlsxBuffer() },
  );
}
