/**
 * EXPLAIN helper for the hot read paths (BENCHMARK-REPORT §7). Prints the plan shape and timing for
 * the queries the driver screens hit, with and without `enable_seqscan`, so the effect of the
 * `perf_indexes` migration is visible even on a small local dataset.
 *
 *   pnpm --filter @cb/api exec tsx scripts/explain-hot-queries.ts
 *
 * Read-only. Safe to run against a development database; never needs production data.
 */
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

interface Case {
  name: string;
  sql: string;
}

async function plan(where: string, params: unknown[]): Promise<{ scan: string; time: number }> {
  const rows = await prisma.$queryRawUnsafe<{ 'QUERY PLAN': string }[]>(`EXPLAIN (ANALYZE, BUFFERS) ${where}`, ...params);
  const text = rows.map((r) => r['QUERY PLAN']).join('\n');
  const scan = /Index Only Scan|Bitmap Index Scan|Index Scan|Seq Scan/.exec(text)?.[0] ?? 'unknown';
  const time = Number(/Execution Time: ([\d.]+) ms/.exec(text)?.[1] ?? '0');
  return { scan, time };
}

async function main(): Promise<void> {
  const tenant = await prisma.tenant.findFirstOrThrow({ select: { id: true } });
  const today = new Date().toISOString().slice(0, 10);
  const window = await prisma.bulkWindow.findFirst({ select: { id: true } });
  const driver = await prisma.driver.findFirst({ select: { id: true } });
  const ann = await prisma.announcement.findFirst({ select: { id: true } });

  const cases: Case[] = [
    {
      name: 'announcements list (today, ACTIVE, ordered)',
      sql: `SELECT id FROM announcements
            WHERE "tenantId" = $1::uuid AND "announceDate" = $2::text AND status = 'ACTIVE' AND "deletedAt" IS NULL
            ORDER BY "announceTime" DESC, number DESC LIMIT 300`,
    },
    {
      name: "today's hall days",
      sql: `SELECT id FROM hall_days WHERE "tenantId" = $1::uuid AND date = $2::text`,
    },
    ...(window
      ? [
          {
            name: 'reservations of one bulk window (not cancelled)',
            sql: `SELECT id FROM reservations WHERE "bulkWindowId" = $3::uuid AND status <> 'CANCELLED'`,
          },
        ]
      : []),
    ...(ann
      ? [
          {
            name: 'units of one announcement in seq order',
            sql: `SELECT id FROM load_units WHERE "announcementId" = $4::uuid ORDER BY seq ASC`,
          },
        ]
      : []),
    ...(driver
      ? [
          {
            name: 'active reservations of one driver',
            sql: `SELECT id FROM reservations WHERE "driverId" = $5::uuid AND status IN ('RESERVED','ARRIVED','LOADED','EXITED','CANCEL_REQUESTED')`,
          },
        ]
      : []),
  ];

  const params = [tenant.id, today, window?.id ?? null, ann?.id ?? null, driver?.id ?? null];
  const counts = await prisma.$queryRawUnsafe<{ a: number; u: number; r: number }[]>(
    `SELECT (SELECT count(*) FROM announcements)::int a, (SELECT count(*) FROM load_units)::int u, (SELECT count(*) FROM reservations)::int r`,
  );

  console.log(`dataset: announcements=${counts[0]?.a} units=${counts[0]?.u} reservations=${counts[0]?.r}\n`);
  for (const c of cases) {
    const natural = await plan(c.sql, params);
    // Force the planner's hand: if a matching index exists it must win once seq scans are penalised.
    await prisma.$executeRawUnsafe(`SET enable_seqscan = off`);
    const forced = await plan(c.sql, params);
    await prisma.$executeRawUnsafe(`RESET enable_seqscan`);
    const verdict = natural.scan === 'Seq Scan' && forced.scan !== 'Seq Scan' ? 'index available, planner prefers seq (small table)' : 'planner uses the index';
    console.log(`${c.name}
  natural: ${natural.scan} · ${natural.time.toFixed(2)} ms
  seqscan=off: ${forced.scan} · ${forced.time.toFixed(2)} ms  (${verdict})`);
  }
}

main()
  .catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
