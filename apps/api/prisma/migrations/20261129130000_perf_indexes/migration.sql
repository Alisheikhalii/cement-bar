-- Phase A3 (BENCHMARK-REPORT §7): non-destructive indexes for the hot read paths.
--
-- All statements are additive and idempotent. `CREATE INDEX CONCURRENTLY` cannot run inside a
-- Prisma migration transaction, so plain CREATE INDEX is used here; on a production table it takes
-- a SHARE lock (reads continue, writes wait briefly). For very large tables run the same statements
-- manually with CONCURRENTLY (Runbook §8.0) and mark this migration as applied.

-- 1) Announcement list (GET /driver/loads, /driver/loads/cities, factory lists):
--    tenantId + announceDate + status (+ hall) with the exact list ordering.
CREATE INDEX IF NOT EXISTS announcements_list_idx
  ON announcements ("tenantId", "announceDate", "announceTime" DESC, number DESC)
  WHERE status = 'ACTIVE' AND "deletedAt" IS NULL;

CREATE INDEX IF NOT EXISTS announcements_hall_day_idx
  ON announcements ("hallId", "announceDate", status)
  WHERE "deletedAt" IS NULL;

-- 2) Today's hall days by tenant (GET /driver/queue/halls, /driver/loads, scheduler):
--    currently only unique (hallId, date) exists, so tenant+date is a Seq Scan.
CREATE INDEX IF NOT EXISTS hall_days_tenant_date_idx
  ON hall_days ("tenantId", date);

-- 3) Reservations of one bulk window (reservedInWindow / window counts).
CREATE INDEX IF NOT EXISTS reservations_bulk_window_idx
  ON reservations ("bulkWindowId")
  WHERE status <> 'CANCELLED';

-- 4) Units of one announcement in seq order (include: { units: orderBy seq }).
CREATE INDEX IF NOT EXISTS load_units_announcement_seq_idx
  ON load_units ("announcementId", seq);

-- 5) Driver's active reservations (buildContext: active-free count, per-window already-reserved).
CREATE INDEX IF NOT EXISTS reservations_driver_status_created_idx
  ON reservations ("driverId", status, "reservedAt" DESC);
