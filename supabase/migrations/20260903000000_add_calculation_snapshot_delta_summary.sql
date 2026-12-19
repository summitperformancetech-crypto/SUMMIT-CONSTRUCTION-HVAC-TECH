-- Takeoff-pipeline v2, Stage 10 (revision handling): "create a new
-- numbered revision with a delta summary (rooms added or removed, area
-- deltas, opening deltas)." calculation_snapshots has no update policy
-- at all - immutable by design (20260811220615_add_calculation_snapshots.sql's
-- own comment: "snapshots are immutable once written") - so the delta
-- has to be known and stored AT INSERT TIME for the new version, never
-- patched in afterward. Nullable: version 1 (the first Finalize) has no
-- prior snapshot to diff against, and this column predates no existing
-- row (additive, no backfill needed - no existing revision rows have a
-- delta today since this feature didn't exist yet).
alter table public.calculation_snapshots
  add column if not exists delta_summary jsonb;

comment on column public.calculation_snapshots.delta_summary is
  'lib/revisionDelta.ts''s RevisionDelta, computed once by app/api/reports/revise/route.ts against the immediately-prior version at the moment this row is inserted. Null on version 1 (no prior snapshot) and on any row written before this feature existed.';
