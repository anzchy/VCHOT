-- The selected sync (/api/v1/selected/*) is removed (#34); nothing writes or reads the ledger. Deletion approved (2026-12-07).
DROP TABLE IF EXISTS selected_ledger;
