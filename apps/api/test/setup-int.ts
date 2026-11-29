/**
 * Integration-suite cleanup that runs once before the first test file: removes tenants left behind
 * by a previous run that was killed (for example when the dev machine crashed). Without this, stale
 * `test-*` tenants accumulate and change single-tenant assumptions (e.g. the public-registration
 * boundary in register-driver).
 */
import { PrismaClient } from '@prisma/client';

export default async function setup(): Promise<void> {
  const prisma = new PrismaClient();
  try {
    const stale = await prisma.tenant.findMany({ where: { name: { startsWith: 'test-' } }, select: { id: true } });
    if (stale.length === 0) return;
    // Deleting a tenant with the Prisma client cascades nothing, so call the fixture dispose path
    // lazily (it needs a TestApp-shaped object only for the Prisma client and crypto).
    const { sweepStaleFixtures } = await import('./helpers/fixtures');
    const removed = await sweepStaleFixtures({ prisma } as unknown as Parameters<typeof sweepStaleFixtures>[0]);
    console.info(`[int-setup] removed ${removed}/${stale.length} stale test tenants`);
  } finally {
    await prisma.$disconnect();
  }
}
