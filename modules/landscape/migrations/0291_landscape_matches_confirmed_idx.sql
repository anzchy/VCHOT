-- A report is confirmed for one company of a landscape at most. The other tiers' key also has the prompt's version
-- (ADR-0004), so this one covers the confirmed rows only.
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS landscape_matches_confirmed_idx
  ON landscape_matches (landscape, article_id, revision, text_hash) WHERE tier = 'confirmed';
