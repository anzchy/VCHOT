-- Fills the statistics object 0205 rebuilt, instead of waiting for autovacuum to analyze the table.
ANALYZE publications (visibility, selected, visible_after);
