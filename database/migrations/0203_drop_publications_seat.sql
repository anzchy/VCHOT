-- One seat per fact served the selected sync and machine exits, all removed by #34; the representative is now picked when read. Deletion approved (2026-12-07). Its partial index (0055) goes with it, and so does the statistics object 0056 built on it; 0205 rebuilds that on the remaining columns.
ALTER TABLE publications DROP COLUMN IF EXISTS seat;
