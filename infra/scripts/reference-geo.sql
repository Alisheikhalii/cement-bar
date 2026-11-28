-- Static geography reference data for the first production install.
--
-- Source of truth: apps/api/prisma/seed/data.ts (PROVINCES). The production image
-- contains no seed runner (tsx is a devDependency), so this SQL is applied once by
-- infra/scripts/bootstrap-admin.sh before the factory creates destinations.
--
-- Keep this file in sync with seed/data.ts. If the list changes, update both
-- (or move the reference data into a migration in a future phase).
-- Idempotent: safe to run repeatedly.

INSERT INTO "provinces" ("id", "name") VALUES
  (17, 'فارس'),
  (21, 'کرمان'),
  (31, 'یزد')
ON CONFLICT DO NOTHING;

INSERT INTO "cities" ("id", "provinceId", "name") VALUES
  (1701, 17, 'نی‌ریز'),
  (1702, 17, 'شیراز'),
  (1703, 17, 'بوانات'),
  (1704, 17, 'آباده طشک'),
  (1705, 17, 'اقلید'),
  (1706, 17, 'خرامه'),
  (1707, 17, 'مرودشت'),
  (1708, 17, 'سروستان'),
  (1709, 17, 'فسا'),
  (1710, 17, 'قطرویه'),
  (1711, 17, 'استهبان'),
  (1712, 17, 'داراب'),
  (1713, 17, 'آباده'),
  (1714, 17, 'جهرم'),
  (1715, 17, 'لار'),
  (1716, 17, 'کازرون'),
  (1717, 17, 'فیروزآباد'),
  (1718, 17, 'زرقان'),
  (1719, 17, 'صفاشهر'),
  (1720, 17, 'ارسنجان'),
  (1721, 17, 'کوار'),
  (1722, 17, 'خنج'),
  (1723, 17, 'لامرد'),
  (1724, 17, 'سپیدان'),
  (1725, 17, 'فراشبند'),
  (2101, 21, 'کرمان'),
  (2102, 21, 'سیرجان'),
  (2103, 21, 'شهربابک'),
  (2104, 21, 'رفسنجان'),
  (2105, 21, 'بافت'),
  (2106, 21, 'زرند'),
  (2107, 21, 'بم'),
  (2108, 21, 'جیرفت'),
  (2109, 21, 'انار'),
  (2110, 21, 'بردسیر'),
  (3101, 31, 'یزد'),
  (3102, 31, 'مهریز'),
  (3103, 31, 'تفت'),
  (3104, 31, 'میبد'),
  (3105, 31, 'اردکان'),
  (3106, 31, 'ابرکوه')
ON CONFLICT DO NOTHING;
