-- 0203 dropped publications.seat and with it this statistics object (0056 named the column). Every exit still filters
-- on visibility, selected and visible_after; without their joint frequencies the planner understates the selected
-- set and can prefer a full scan plus sort to an ordered index read. Rebuilt on the remaining columns (#34).
CREATE STATISTICS publications_release_selection_stats (mcv)
  ON visibility, selected, visible_after FROM publications;
