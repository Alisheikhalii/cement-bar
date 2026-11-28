/**
 * Idempotent benchmark seed (PLAN P4 / agent N). Adds a large, repeatable dataset on top of the
 * normal demo seed without touching demo entities:
 *
 *   - 50 carriers `BENCH01..BENCH50`
 *   - 1000 APPROVED drivers (one shared argon2 hash), 20 per carrier, each with a vehicle
 *   - 200 ACTIVE announcements for *today* (120 bag TIMED, 50 bulk GROUP, 30 FREE) + load units
 *   - one bulk group + rotation state per carrier so the bulk read/advance path is exercised
 *   - today's bag and bulk hall days OPEN with a long priority window
 *
 * Re-running resets only rows owned by the bench namespace (mobile prefix `0918`, announcement
 * numbers >= 900000, carriers `BENCH*`) so k6 scenarios can be repeated without a fresh database.
 *
 *   pnpm --filter @cb/api db:seed:bench
 *
 * Run `pnpm db:seed` first: master data (halls, products, packaging, loader types, city,
 * loading location) is reused, never created here.
 */
import { randomUUID } from 'node:crypto';
import { PrismaClient, Prisma } from '@prisma/client';
import { localDate } from '@cb/shared';
import { loadConfig, loadDotEnv } from '../src/config/app-config';
import { FieldCrypto } from '../src/common/crypto/field-crypto';
import { hashPassword } from '../src/modules/auth/password.service';
import * as D from './seed/data';

loadDotEnv();
const config = loadConfig();
const prisma = new PrismaClient();
const crypto = new FieldCrypto(config.fieldEncryptionKey, config.fieldHashKey);

const MIN_MS = 60_000;
const HOUR_MS = 3_600_000;

const CARRIER_COUNT = intEnv('BENCH_CARRIERS', 50);
const DRIVER_COUNT = intEnv('BENCH_DRIVERS', 1000);
const ANNOUNCEMENT_COUNT = intEnv('BENCH_ANNOUNCEMENTS', 200);
const MOBILE_PREFIX = process.env.BENCH_MOBILE_PREFIX ?? '0918';
const BENCH_PASSWORD = process.env.BENCH_PASSWORD ?? D.PASSWORDS.driver;
/** Announcement numbers live above the demo counter range so the two never collide. */
const NUMBER_BASE = 900_000;
const NUMBER_SPAN = 10_000;

function intEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  const n = raw === undefined || raw === '' ? fallback : Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} must be a positive integer`);
  return n;
}

const pad = (n: number, width: number): string => String(n).padStart(width, '0');

/** k6 derives the same identities: <prefix><7 digits>, e.g. 09180000001. */
function mobileFor(i: number): string {
  const mobile = `${MOBILE_PREFIX}${pad(i, 7)}`;
  if (!/^09\d{9}$/.test(mobile)) throw new Error(`BENCH_MOBILE_PREFIX produces an invalid mobile: ${mobile}`);
  return mobile;
}

/** Valid Iranian national id (10 digits with mod-11 check) in a range disjoint from the demo seed. */
function nationalIdFor(i: number): string {
  const base = String(300_000_000 + i * 104_729).slice(-9).padStart(9, '0');
  const digits = base.split('').map(Number);
  const sum = digits.reduce((acc, d, k) => acc + d * (10 - k), 0);
  const r = sum % 11;
  return `${base}${r < 2 ? r : 11 - r}`;
}

/** Region 99 is unused by the demo seed (10..98); serial+letter is unique for i <= 9000. */
function plateFor(i: number): string {
  const letter = D.PLATE_LETTERS_CYCLE[(i - 1) % D.PLATE_LETTERS_CYCLE.length]!;
  const serial = pad(100 + ((i - 1) % 900), 3);
  return `99${letter}${serial}-63`;
}

const smartCardFor = (i: number): string => `9${pad(i, 7)}`;

interface Master {
  tenantId: string;
  bagHall: { id: string; title: string };
  bulkHall: { id: string; title: string };
  productId: string;
  bagPackagingId: string;
  bulkPackagingId: string;
  loadingLocationId: string;
  cityId: number;
  flatbedId: string;
  bunkerId: string;
}

async function loadMaster(tenantId: string): Promise<Master> {
  const [bagHall, bulkHall, product, bagPackaging, bulkPackaging, location, city, flatbed, bunker] =
    await Promise.all([
      prisma.hall.findFirst({ where: { tenantId, category: 'BAG', active: true }, orderBy: { createdAt: 'asc' } }),
      prisma.hall.findFirst({ where: { tenantId, category: 'BULK', active: true }, orderBy: { createdAt: 'asc' } }),
      prisma.product.findFirst({ where: { tenantId }, orderBy: { createdAt: 'asc' } }),
      prisma.packagingType.findFirst({ where: { tenantId, category: 'BAG' }, orderBy: { createdAt: 'asc' } }),
      prisma.packagingType.findFirst({ where: { tenantId, category: 'BULK' }, orderBy: { createdAt: 'asc' } }),
      prisma.loadingLocation.findFirst({ where: { tenantId }, orderBy: { createdAt: 'asc' } }),
      prisma.city.findFirst({ where: { name: 'نی‌ریز' } }).then((c) => c ?? prisma.city.findFirst({ orderBy: { id: 'asc' } })),
      prisma.loaderType.findFirst({ where: { tenantId, code: 'FLATBED' } }),
      prisma.loaderType.findFirst({ where: { tenantId, code: 'BUNKER' } }),
    ]);
  if (!bagHall || !bulkHall || !product || !bagPackaging || !bulkPackaging || !location || !city || !flatbed || !bunker) {
    throw new Error('master data missing: run `pnpm db:seed` first');
  }
  return {
    tenantId,
    bagHall,
    bulkHall,
    productId: product.id,
    bagPackagingId: bagPackaging.id,
    bulkPackagingId: bulkPackaging.id,
    loadingLocationId: location.id,
    cityId: city.id,
    flatbedId: flatbed.id,
    bunkerId: bunker.id,
  };
}

const isBenchSnapshot = (v: Prisma.JsonValue | undefined): boolean =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && (v as Record<string, unknown>).bench === true;

async function findTenant(): Promise<{ id: string }> {
  const tenant = await prisma.tenant.findFirst({ where: { name: D.TENANT_NAME }, orderBy: { createdAt: 'asc' } });
  if (!tenant) throw new Error('tenant missing: run `pnpm db:seed` first');
  return tenant;
}

async function seedCarriers(tenantId: string): Promise<{ id: string; code: string }[]> {
  const out: { id: string; code: string }[] = [];
  for (let c = 1; c <= CARRIER_COUNT; c += 1) {
    const code = `BENCH${pad(c, 2)}`;
    const carrier = await prisma.carrier.upsert({
      where: { tenantId_code: { tenantId, code } },
      update: { name: `باربری بنچ ${pad(c, 2)}`, status: 'ACTIVE', deletedAt: null },
      create: { tenantId, code, name: `باربری بنچ ${pad(c, 2)}` },
    });
    out.push({ id: carrier.id, code });
  }
  return out;
}

interface SeededDriver {
  id: string;
  carrierId: string;
}

async function seedDrivers(
  master: Master,
  carriers: { id: string; code: string }[],
  passwordHash: string,
): Promise<SeededDriver[]> {
  const driversPerCarrier = Math.ceil(DRIVER_COUNT / carriers.length);
  const yearLater = new Date(Date.now() + 365 * 24 * HOUR_MS);
  const decidedAt = new Date();
  const licenseIssueDate = new Date('2015-01-01T00:00:00.000Z');

  const desired = Array.from({ length: DRIVER_COUNT }, (_, idx) => {
    const i = idx + 1;
    const firstName = D.FIRST_NAMES[(i - 1) % D.FIRST_NAMES.length]!;
    const lastName = D.LAST_NAMES[Math.floor((i - 1) / D.FIRST_NAMES.length) % D.LAST_NAMES.length]!;
    return {
      i,
      mobile: mobileFor(i),
      displayName: `بنچ ${firstName} ${lastName}`,
      firstName,
      lastName,
      carrierId: carriers[Math.floor((i - 1) / driversPerCarrier)]!.id,
      loaderTypeId: i % 2 === 1 ? master.flatbedId : master.bunkerId,
    };
  });
  const mobiles = desired.map((d) => d.mobile);

  // One UPDATE keeps existing rows on the current benchmark password; one INSERT covers new rows.
  await prisma.user.updateMany({
    where: { mobile: { in: mobiles } },
    data: { passwordHash, status: 'ACTIVE', deletedAt: null },
  });
  const existingMobiles = new Set(
    (await prisma.user.findMany({ where: { mobile: { in: mobiles } }, select: { mobile: true } })).map((u) => u.mobile),
  );
  const missingUsers = desired.filter((d) => !existingMobiles.has(d.mobile));
  if (missingUsers.length > 0) {
    await prisma.user.createMany({
      data: missingUsers.map((d) => ({
        tenantId: master.tenantId,
        role: 'DRIVER' as const,
        mobile: d.mobile,
        displayName: d.displayName,
        passwordHash,
      })),
      skipDuplicates: true,
    });
  }
  const users = await prisma.user.findMany({ where: { mobile: { in: mobiles } }, select: { id: true, mobile: true } });
  const userIdByMobile = new Map(users.map((u) => [u.mobile, u.id]));
  const userIds = [...userIdByMobile.values()];

  await prisma.driver.updateMany({
    where: { userId: { in: userIds } },
    data: { status: 'APPROVED', healthCardExpiry: yearLater, decidedAt, deletedAt: null },
  });
  const existingDriverUserIds = new Set(
    (await prisma.driver.findMany({ where: { userId: { in: userIds } }, select: { userId: true } })).map((d) => d.userId),
  );
  const missingDrivers = desired.filter((d) => !existingDriverUserIds.has(userIdByMobile.get(d.mobile)!));
  if (missingDrivers.length > 0) {
    await prisma.driver.createMany({
      data: missingDrivers.map((d) => ({
        tenantId: master.tenantId,
        userId: userIdByMobile.get(d.mobile)!,
        carrierId: d.carrierId,
        status: 'APPROVED' as const,
        firstName: d.firstName,
        lastName: d.lastName,
        nationalIdEnc: crypto.encrypt(nationalIdFor(d.i)),
        nationalIdHash: crypto.hash(nationalIdFor(d.i)),
        licenseNo: `BENCH-${pad(d.i, 6)}`,
        licenseIssueDate,
        birthCityId: master.cityId,
        healthCardExpiry: yearLater,
        decidedAt,
      })),
      skipDuplicates: true,
    });
  }
  const drivers = await prisma.driver.findMany({ where: { userId: { in: userIds } }, select: { id: true, userId: true } });
  const driverIdByUserId = new Map(drivers.map((d) => [d.userId, d.id]));

  const smartCards = desired.map((d) => smartCardFor(d.i));
  await prisma.vehicle.updateMany({
    where: { smartCardNo: { in: smartCards } },
    data: { active: true, smartCardExpiry: yearLater, inspectionExpiry: yearLater },
  });
  const existingCards = new Set(
    (await prisma.vehicle.findMany({ where: { smartCardNo: { in: smartCards } }, select: { smartCardNo: true } })).map((v) => v.smartCardNo),
  );
  const missingVehicles = desired.filter((d) => !existingCards.has(smartCardFor(d.i)));
  if (missingVehicles.length > 0) {
    await prisma.vehicle.createMany({
      data: missingVehicles.map((d) => ({
        tenantId: master.tenantId,
        driverId: driverIdByUserId.get(userIdByMobile.get(d.mobile)!)!,
        smartCardNo: smartCardFor(d.i),
        plate: plateFor(d.i),
        loaderTypeId: d.loaderTypeId,
        smartCardExpiry: yearLater,
        inspectionExpiry: yearLater,
        active: true,
      })),
      skipDuplicates: true,
    });
  }

  return desired.map((d) => ({
    id: driverIdByUserId.get(userIdByMobile.get(d.mobile)!)!,
    carrierId: d.carrierId,
  }));
}

interface DayTimes {
  t0At: Date;
  priorityEndAt: Date | null;
  hallEndAt: Date;
}

function benchTimes(now: Date, withPriority: boolean): DayTimes {
  return {
    t0At: new Date(now.getTime() - 10 * MIN_MS),
    priorityEndAt: withPriority ? new Date(now.getTime() + 6 * HOUR_MS) : null,
    hallEndAt: new Date(now.getTime() + 8 * HOUR_MS),
  };
}

/** Upsert today's hall day, but leave a non-bench day untouched (never destroy factory data). */
async function ensureBenchDay(
  master: Master,
  hall: { id: string; title: string },
  date: string,
  times: DayTimes,
): Promise<{ id: string; bench: boolean }> {
  const existing = await prisma.hallDay.findUnique({ where: { hallId_date: { hallId: hall.id, date } } });
  if (existing && !isBenchSnapshot(existing.policySnapshot)) {
    console.warn(`[bench] hall day ${hall.title} ${date} already exists (non-bench); leaving it unchanged`);
    return { id: existing.id, bench: false };
  }
  const day = await prisma.hallDay.upsert({
    where: { hallId_date: { hallId: hall.id, date } },
    update: { ...times, status: 'OPEN', policySnapshot: { bench: true } },
    create: {
      tenantId: master.tenantId,
      hallId: hall.id,
      date,
      ...times,
      status: 'OPEN',
      policySnapshot: { bench: true },
    },
  });
  return { id: day.id, bench: true };
}

interface BenchIds {
  carriers: string[];
  drivers: string[];
  announcements: string[];
}

async function resetBench(ids: BenchIds, hallDayIds: string[], bulkHallId: string): Promise<void> {
  const reservationWhere: Prisma.ReservationWhereInput =
    ids.drivers.length === 0 && ids.announcements.length === 0
      ? { id: { in: [] } }
      : {
          OR: [
            ...(ids.drivers.length ? [{ driverId: { in: ids.drivers } }] : []),
            ...(ids.announcements.length ? [{ unit: { announcementId: { in: ids.announcements } } }] : []),
          ],
        };
  const reservations = await prisma.reservation.findMany({ where: reservationWhere, select: { id: true } });
  const reservationIds = reservations.map((r) => r.id);
  if (reservationIds.length > 0) {
    await prisma.cancelRequest.deleteMany({ where: { reservationId: { in: reservationIds } } });
    await prisma.reservation.deleteMany({ where: { id: { in: reservationIds } } });
  }

  if (ids.drivers.length > 0) {
    await prisma.bagTurn.deleteMany({ where: { hallDayId: { in: hallDayIds }, driverId: { in: ids.drivers } } });
    await prisma.bulkGroupMember.deleteMany({ where: { driverId: { in: ids.drivers } } });
  }
  if (ids.carriers.length > 0) {
    const bulkDays = await prisma.bulkDay.findMany({
      where: { carrierId: { in: ids.carriers }, hallDayId: { in: hallDayIds } },
      select: { id: true },
    });
    const bulkDayIds = bulkDays.map((d) => d.id);
    if (bulkDayIds.length > 0) {
      await prisma.bulkWindow.deleteMany({ where: { bulkDayId: { in: bulkDayIds } } });
      await prisma.bulkDay.deleteMany({ where: { id: { in: bulkDayIds } } });
    }
    await prisma.bulkRotationState.deleteMany({ where: { carrierId: { in: ids.carriers }, hallId: bulkHallId } });
  }
}

interface AnnPlan {
  index: number;
  hallId: string;
  hallDayId: string;
  carrierId: string;
  allocation: 'TIMED' | 'GROUP' | 'FREE';
  packagingId: string;
  units: number;
  description: string;
}

function planAnnouncements(master: Master, carriers: { id: string }[], bagDayId: string, bulkDayId: string): AnnPlan[] {
  const bagTimed = Math.round(ANNOUNCEMENT_COUNT * 0.6);
  const bulkGroup = Math.round(ANNOUNCEMENT_COUNT * 0.25);
  const free = ANNOUNCEMENT_COUNT - bagTimed - bulkGroup;
  const bagFree = Math.floor(free / 2);
  const plans: AnnPlan[] = [];
  for (let k = 1; k <= ANNOUNCEMENT_COUNT; k += 1) {
    const freeIndex = k - bagTimed - bulkGroup;
    const isFree = k > bagTimed + bulkGroup;
    const isBagFree = isFree && freeIndex <= bagFree;
    const isGroup = k > bagTimed && !isFree;
    const isStorm = isFree && freeIndex === 1;
    const allocation: AnnPlan['allocation'] = isGroup ? 'GROUP' : isFree ? 'FREE' : 'TIMED';
    const inBag = !isGroup && !(isFree && !isBagFree);
    const units = isStorm ? 1 : 3 + (k % 6);
    const carrierId = carriers[(k - 1) % carriers.length]!.id;
    plans.push({
      index: k,
      hallId: inBag ? master.bagHall.id : master.bulkHall.id,
      hallDayId: inBag ? bagDayId : bulkDayId,
      carrierId,
      allocation,
      packagingId: inBag ? master.bagPackagingId : master.bulkPackagingId,
      units,
      description: isStorm ? 'BENCH STORM FREE UNIT' : `BENCH ${allocation} #${k}`,
    });
  }
  return plans;
}

async function seedAnnouncements(master: Master, plans: AnnPlan[], today: string): Promise<string[]> {
  // Recreate the bench announcements so every run starts from a clean, OPEN unit set. Reservations
  // and bench turns were already removed by resetBench().
  const prior = await prisma.announcement.findMany({
    where: { tenantId: master.tenantId, number: { gte: NUMBER_BASE, lt: NUMBER_BASE + NUMBER_SPAN } },
    select: { id: true },
  });
  const priorIds = prior.map((a) => a.id);
  if (priorIds.length > 0) {
    await prisma.loadUnitAllocationChange.deleteMany({ where: { unit: { announcementId: { in: priorIds } } } });
    await prisma.bagPriority.deleteMany({ where: { announcementId: { in: priorIds } } });
    await prisma.loadUnit.deleteMany({ where: { announcementId: { in: priorIds } } });
    await prisma.announcement.deleteMany({ where: { id: { in: priorIds } } });
  }

  const rows = plans.map((p) => ({
    id: randomUUID(),
    tenantId: master.tenantId,
    carrierId: p.carrierId,
    hallId: p.hallId,
    hallDayId: p.hallDayId,
    number: NUMBER_BASE + p.index,
    status: 'ACTIVE' as const,
    announceDate: today,
    announceTime: '08:00',
    destCityId: master.cityId,
    productId: master.productId,
    packagingTypeId: p.packagingId,
    cargoValue: 0n,
    loadingLocationId: master.loadingLocationId,
    fareCalc: 'PER_TRUCK' as const,
    loaderTypeId: master.flatbedId,
    loaderType2Id: master.bunkerId,
    truckCount: p.units,
    weightFromKg: 0,
    weightToKg: 0,
    destFareType: 'عادی',
    farePerTruck: 100n,
    description: p.description,
  }));
  await prisma.announcement.createMany({ data: rows });

  const unitRows = plans.flatMap((p, idx) =>
    Array.from({ length: p.units }, (_, seq) => ({
      tenantId: master.tenantId,
      announcementId: rows[idx]!.id,
      seq: seq + 1,
      allocation: p.allocation,
    })),
  );
  await prisma.loadUnit.createMany({ data: unitRows });
  return rows.map((r) => r.id);
}

async function seedBulkGroups(
  master: Master,
  carriers: { id: string; code: string }[],
  drivers: SeededDriver[],
  today: string,
): Promise<void> {
  const effectiveFrom = new Date(`${today}T00:00:00.000Z`);
  const byCarrier = new Map<string, string[]>();
  for (const d of drivers) {
    const list = byCarrier.get(d.carrierId) ?? [];
    list.push(d.id);
    byCarrier.set(d.carrierId, list);
  }
  const titles = carriers
    .filter((c) => (byCarrier.get(c.id) ?? []).length > 0)
    .map((c) => ({ carrierId: c.id, title: `BENCH GROUP ${c.code}` }));
  const key = (carrierId: string, title: string): string => `${carrierId}|${title}`;
  const existingGroups = await prisma.bulkGroup.findMany({
    where: {
      tenantId: master.tenantId,
      hallId: master.bulkHall.id,
      carrierId: { in: titles.map((t) => t.carrierId) },
      title: { in: titles.map((t) => t.title) },
    },
    select: { id: true, carrierId: true, title: true },
  });
  const existingKeys = new Set(existingGroups.map((g) => key(g.carrierId, g.title)));
  const missingGroups = titles.filter((t) => !existingKeys.has(key(t.carrierId, t.title)));
  if (missingGroups.length > 0) {
    await prisma.bulkGroup.createMany({
      data: missingGroups.map((t) => ({
        id: randomUUID(),
        tenantId: master.tenantId,
        carrierId: t.carrierId,
        hallId: master.bulkHall.id,
        title: t.title,
        sortOrder: 0,
      })),
    });
  }
  const groups = await prisma.bulkGroup.findMany({
    where: {
      tenantId: master.tenantId,
      hallId: master.bulkHall.id,
      carrierId: { in: titles.map((t) => t.carrierId) },
      title: { in: titles.map((t) => t.title) },
    },
    select: { id: true, carrierId: true, title: true },
  });
  const groupByCarrier = new Map(groups.map((g) => [g.carrierId, g.id]));

  // Bench memberships were removed by resetBench(); re-create them in one insert.
  await prisma.bulkGroupMember.deleteMany({ where: { driverId: { in: drivers.map((d) => d.id) } } });
  const membershipRows = drivers
    .filter((d) => groupByCarrier.has(d.carrierId))
    .map((d) => ({
      tenantId: master.tenantId,
      groupId: groupByCarrier.get(d.carrierId)!,
      driverId: d.id,
      effectiveFrom,
    }));
  if (membershipRows.length > 0) await prisma.bulkGroupMember.createMany({ data: membershipRows });

  await prisma.bulkRotationState.createMany({
    data: carriers
      .filter((c) => groupByCarrier.has(c.id))
      .map((c) => ({
        id: randomUUID(),
        tenantId: master.tenantId,
        carrierId: c.id,
        hallId: master.bulkHall.id,
        nextHeadGroupId: groupByCarrier.get(c.id)!,
        cursorGroupId: null,
        cursorRemaining: [],
        cursorInitialized: true,
        settings: { maxLoadsPerDriverPerDay: 2, leftoverAtHallEnd: 'CARRY' },
      })),
  });
}

async function main(): Promise<void> {
  const started = Date.now();
  if (!/^09\d{2}$/.test(MOBILE_PREFIX) || MOBILE_PREFIX === '0912') {
    throw new Error('BENCH_MOBILE_PREFIX must be a 4-digit 09xx prefix and must not be 0912 (demo seed)');
  }
  const tenant = await findTenant();
  const master = await loadMaster(tenant.id);
  const now = new Date();
  const today = localDate(now);
  const bagTimes = benchTimes(now, true);
  const bulkTimes = benchTimes(now, false);
  const passwordHash = await hashPassword(BENCH_PASSWORD);

  const carriers = await seedCarriers(tenant.id);
  console.warn(`[bench] carriers: ${carriers.length}`);
  const drivers = await seedDrivers(master, carriers, passwordHash);
  console.warn(`[bench] drivers/vehicles: ${drivers.length}`);
  const bagDay = await ensureBenchDay(master, master.bagHall, today, bagTimes);
  const bulkDay = await ensureBenchDay(master, master.bulkHall, today, bulkTimes);
  console.warn(`[bench] hall days: bag=${bagDay.id} bulk=${bulkDay.id}`);

  const priorAnnouncements = await prisma.announcement.findMany({
    where: { tenantId: tenant.id, number: { gte: NUMBER_BASE, lt: NUMBER_BASE + NUMBER_SPAN } },
    select: { id: true },
  });
  const priorDrivers = await prisma.driver.findMany({
    where: {
      tenantId: tenant.id,
      user: { mobile: { startsWith: MOBILE_PREFIX } },
    },
    select: { id: true },
  });
  await resetBench(
    {
      carriers: carriers.map((c) => c.id),
      drivers: priorDrivers.map((d) => d.id),
      announcements: priorAnnouncements.map((a) => a.id),
    },
    [bagDay.id, bulkDay.id],
    master.bulkHall.id,
  );
  console.warn('[bench] reset previous bench reservations/turns/bulk state');

  // Only reset the turn counter when the day is ours; a non-bench day keeps its real sequence.
  if (bagDay.bench) {
    const remaining = await prisma.bagTurn.count({ where: { hallDayId: bagDay.id } });
    await prisma.$executeRaw`UPDATE hall_days SET "turnSeq" = ${remaining} WHERE id = ${bagDay.id}::uuid`;
  }
  await prisma.hallDay.updateMany({
    where: {
      tenantId: tenant.id,
      date: { lt: today },
      status: { in: ['SCHEDULED', 'OPEN', 'ALLOCATING'] },
      policySnapshot: { path: ['bench'], equals: true },
    },
    data: { status: 'CLOSED' },
  });

  const plans = planAnnouncements(master, carriers, bagDay.id, bulkDay.id);
  const announcementIds = await seedAnnouncements(master, plans, today);
  console.warn(`[bench] announcements: ${announcementIds.length}`);
  await seedBulkGroups(master, carriers, drivers, today);
  console.warn('[bench] bulk groups/rotations ready');

  const stormPlan = plans.find((p) => p.units === 1 && p.allocation === 'FREE');
  const [benchDrivers, benchVehicles, benchUnits, storm] = await Promise.all([
    prisma.driver.count({ where: { id: { in: drivers.map((d) => d.id) } } }),
    prisma.vehicle.count({ where: { driverId: { in: drivers.map((d) => d.id) }, active: true } }),
    prisma.loadUnit.count({ where: { announcementId: { in: announcementIds } } }),
    stormPlan
      ? prisma.announcement.findUnique({
          where: { tenantId_number: { tenantId: tenant.id, number: NUMBER_BASE + stormPlan.index } },
          select: { number: true, description: true, units: { select: { state: true } } },
        })
      : Promise.resolve(null),
  ]);
  const summary = {
    tenant: tenant.id,
    today,
    carriers: carriers.length,
    drivers: benchDrivers,
    vehicles: benchVehicles,
    announcements: announcementIds.length,
    units: benchUnits,
    bagDay: { id: bagDay.id, status: 'OPEN', priorityEndAt: bagTimes.priorityEndAt },
    bulkDay: { id: bulkDay.id, status: 'OPEN', hallEndAt: bulkTimes.hallEndAt },
    stormAnnouncement: storm,
    mobiles: `${mobileFor(1)}..${mobileFor(DRIVER_COUNT)}`,
    password: 'BENCH_PASSWORD (default: Driver@1234)',
    elapsedSeconds: Number(((Date.now() - started) / 1000).toFixed(1)),
  };
  return summary;
}

main()
  .then((summary) => {
    // Flush stdout, then exit explicitly: Prisma's pool can keep the Windows event loop alive.
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`, () => {
      void prisma.$disconnect().finally(() => process.exit(0));
    });
  })
  .catch((e: unknown) => {
    console.error('bench seed failed:', e instanceof Error ? e.message : e);
    void prisma.$disconnect().finally(() => process.exit(1));
  });
