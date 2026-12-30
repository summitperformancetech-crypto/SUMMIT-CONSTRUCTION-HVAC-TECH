-- Design choices moved out of Field Review (pipeline stage 6):
--   duct insulation spec + minimum duct diameter -> Manual D (stage 11)
--   HVAC equipment location                     -> Equipment / Manual S (stage 12)
--
-- The drawings never give these, so they used to sit in Field Review as
-- UNRESOLVED building_envelope items. Each is now one card at the stage
-- that uses it, pre-filled, and answered only when a person presses
-- Confirm (same pattern as the project supply duct setting,
-- 20261229010000).
--
-- Additive only: every column is nullable, so existing projects are
-- unchanged. A null confirmed_at means not confirmed; Manual D applies a
-- minimum duct diameter only once manual_d_design_confirmed_at is set.
alter table public.projects
  add column if not exists duct_insulation_spec text,
  add column if not exists duct_minimum_diameter_in numeric,
  add column if not exists manual_d_design_confirmed_at timestamp with time zone,
  add column if not exists hvac_equipment_location text,
  add column if not exists hvac_equipment_location_confirmed_at timestamp with time zone;

alter table public.projects
  drop constraint if exists projects_duct_minimum_diameter_in_check;
alter table public.projects
  add constraint projects_duct_minimum_diameter_in_check
    check (duct_minimum_diameter_in is null or duct_minimum_diameter_in > 0);

comment on column public.projects.duct_insulation_spec is
  'Duct insulation spec confirmed at Manual D (stage 11). Pre-filled from a drawing note or the project supply duct R-value.';
comment on column public.projects.duct_minimum_diameter_in is
  'Minimum duct diameter in inches confirmed at Manual D (stage 11). Null = no project minimum. Applied to sizing only once manual_d_design_confirmed_at is set.';
comment on column public.projects.manual_d_design_confirmed_at is
  'When a person confirmed the Manual D duct insulation spec and minimum duct diameter. Null = not confirmed.';
comment on column public.projects.hvac_equipment_location is
  'Where the HVAC equipment is located, confirmed at Equipment / Manual S (stage 12). Pre-filled from a drawing note or the attic type (attic).';
comment on column public.projects.hvac_equipment_location_confirmed_at is
  'When a person confirmed the HVAC equipment location. Null = not confirmed (a pre-fill does not count).';
