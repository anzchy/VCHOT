-- The per-fact lease kept two pushes of the same news apart; it served only the push of newly selected items, removed by #34 (user decision 4: delete the selected push and its stored state).
DROP TABLE IF EXISTS delivery_leases;
