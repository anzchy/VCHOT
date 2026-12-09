-- Internal reference resolved only through the guarded confirmed rows in the same snapshot.
ALTER TABLE funding_rumours ADD COLUMN IF NOT EXISTS confirmation_article_id text;
