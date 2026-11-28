#!/usr/bin/env node
/*
 * First-install bootstrap for production: creates (or finds) the tenant and one
 * FACTORY_OPERATOR account. Idempotent. Runs inside the api image so
 * @prisma/client, argon2 and the Prisma engine are exactly the production versions.
 *
 * Invoked by infra/scripts/bootstrap-admin.sh:
 *   docker compose run --rm --no-deps --entrypoint node api - < bootstrap-admin.js
 *
 * Environment:
 *   ADMIN_USERNAME      factory operator username (default: factory)
 *   ADMIN_PASSWORD      required, min 12 chars (passed by the shell script, never in argv)
 *   TENANT_NAME         tenant display name (default: سیمان خاکستری نی‌ریز)
 *   ADMIN_DISPLAY_NAME  display name (default: اپراتور کارخانه)
 *   TENANT_ID           optional existing tenant UUID (otherwise looked up by name)
 *   RESET_PASSWORD=1    reset the existing operator's password instead of only reporting
 *
 * stdout: exactly one machine-readable line `PUBLIC_TENANT_ID=<uuid>`.
 * stderr: human-readable progress.
 */
'use strict';

const { createRequire } = require('node:module');

function fail(message) {
  console.error(`[bootstrap] ERROR: ${message}`);
  process.exit(1);
}

let requireFromApp;
try {
  requireFromApp = createRequire('/app/package.json');
} catch (error) {
  fail(`cannot resolve production modules from /app: ${error instanceof Error ? error.message : error}`);
}

const { PrismaClient } = requireFromApp('@prisma/client');
const argon2 = requireFromApp('argon2');

// Keep password hashing parameters identical to the application (AUTH.argon2).
let argon2Options;
try {
  const { AUTH } = requireFromApp('/app/dist/config/app-config.js');
  argon2Options = { type: argon2.argon2id, ...AUTH.argon2 };
} catch {
  console.error('[bootstrap] WARNING: could not read AUTH.argon2 from dist; using the documented defaults');
  argon2Options = { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 };
}

const username = (process.env.ADMIN_USERNAME || 'factory').trim();
const password = process.env.ADMIN_PASSWORD || '';
const tenantName = (process.env.TENANT_NAME || 'سیمان خاکستری نی‌ریز').trim();
const displayName = (process.env.ADMIN_DISPLAY_NAME || 'اپراتور کارخانه').trim();
const tenantIdEnv = (process.env.TENANT_ID || '').trim();
const resetPassword = process.env.RESET_PASSWORD === '1';

if (!/^[A-Za-z0-9._-]{3,64}$/.test(username)) {
  fail('ADMIN_USERNAME must be 3-64 characters: letters, digits, dot, underscore or dash');
}
if (password.length < 12) fail('ADMIN_PASSWORD must be at least 12 characters');
if (password === username) fail('ADMIN_PASSWORD must not equal the username');
if (!tenantName) fail('TENANT_NAME must not be empty');

const prisma = new PrismaClient();

async function main() {
  const passwordHash = await argon2.hash(password, argon2Options);

  const result = await prisma.$transaction(async (tx) => {
    let tenant;
    if (tenantIdEnv) {
      tenant = await tx.tenant.findUnique({ where: { id: tenantIdEnv } });
      if (!tenant) fail(`TENANT_ID does not exist: ${tenantIdEnv}`);
      console.error(`[bootstrap] tenant (by id): ${tenant.id}`);
    } else {
      tenant = await tx.tenant.findFirst({
        where: { name: tenantName },
        orderBy: { createdAt: 'asc' },
      });
      if (tenant) {
        console.error(`[bootstrap] tenant exists: ${tenant.id}`);
      } else {
        tenant = await tx.tenant.create({ data: { name: tenantName, timezone: 'Asia/Tehran' } });
        console.error(`[bootstrap] tenant created: ${tenant.id}`);
      }
    }

    const existing = await tx.user.findUnique({ where: { username } });
    if (existing) {
      if (existing.role !== 'FACTORY_OPERATOR') {
        fail(`user "${username}" already exists with role ${existing.role}; choose another username`);
      }
      if (existing.tenantId !== tenant.id) {
        fail(`user "${username}" belongs to another tenant; choose another username`);
      }
      if (!resetPassword) {
        console.error(`[bootstrap] factory operator "${username}" already exists (use --reset-password to change it)`);
      } else {
        await tx.user.update({
          where: { id: existing.id },
          data: {
            passwordHash,
            mustChangePassword: false,
            status: 'ACTIVE',
            failedLogins: 0,
            lockedUntil: null,
          },
        });
        await tx.auditLog.create({
          data: {
            tenantId: tenant.id,
            actorRole: 'FACTORY_OPERATOR',
            action: 'bootstrap.password_reset',
            entity: 'User',
            entityId: existing.id,
            after: { username, resetBy: 'bootstrap-admin.sh' },
          },
        });
        console.error(`[bootstrap] password reset for "${username}"`);
      }
    } else {
      const user = await tx.user.create({
        data: {
          tenantId: tenant.id,
          role: 'FACTORY_OPERATOR',
          username,
          displayName,
          passwordHash,
          status: 'ACTIVE',
          mustChangePassword: false,
        },
      });
      await tx.auditLog.create({
        data: {
          tenantId: tenant.id,
          actorRole: 'FACTORY_OPERATOR',
          action: 'bootstrap.factory_operator',
          entity: 'User',
          entityId: user.id,
          after: { username, role: 'FACTORY_OPERATOR' },
        },
      });
      console.error(`[bootstrap] factory operator created: "${username}"`);
    }

    return tenant;
  });

  console.log(`PUBLIC_TENANT_ID=${result.id}`);
  console.error('[bootstrap] done. Put the PUBLIC_TENANT_ID above in infra/docker/.env.prod, then recreate api+worker.');
}

main()
  .catch((error) => {
    fail(error instanceof Error ? error.message : String(error));
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
