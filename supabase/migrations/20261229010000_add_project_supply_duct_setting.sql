-- Project-level supply duct setting (Rooms & Envelope, pipeline stage 7).
--
-- The drawings never show ductwork, so the per-room construction-based
-- duct defaults (rooms.duct_location / rooms.duct_insulation_r_value with
-- duct_source = 'default') used to surface as dozens of UNRESOLVED badges
-- in Field Review (stage 6). Duct location and R-value are a design input
-- Manual J (stage 9) needs for duct gains/losses and Manual D (stage 11)
-- uses for design, so they move to ONE project-level question in
-- Rooms & Envelope. Every conditioned room inherits the project setting;
-- the existing per-room rooms.duct_* columns become an optional per-room
-- override.
--
-- projects.duct_location / projects.duct_insulation_r_value already exist
-- (20260810034611_add_doors_ventilation_ducts_zones_fields.sql) but are
-- not reused: that duct_location column's check constraint only allows
-- 'attic' / 'crawlspace' / 'conditioned_space' / 'other', not the 7
-- per-room values in lib/constants/ductLocations.ts that Manual J reads,
-- and there is no confirmation flag. New supply_duct_* columns keep the
-- same value set as rooms.duct_location, mirrored from
-- lib/constants/ductLocations.ts (DUCT_LOCATION_VALUES).
--
-- All three columns are nullable / default false, so existing projects
-- are unchanged by this migration. supply_duct_confirmed_at is null until
-- a person presses Confirm; a pre-filled value alone never counts as
-- answered.
alter table public.projects
  add column if not exists supply_duct_location text,
  add column if not exists supply_duct_insulation_r_value numeric,
  add column if not exists supply_duct_confirmed_at timestamp with time zone;

alter table public.projects
  drop constraint if exists projects_supply_duct_location_check;
alter table public.projects
  add constraint projects_supply_duct_location_check
    check (supply_duct_location is null or supply_duct_location = any (array[
      'Attic-Unconditioned', 'Attic-Conditioned', 'Crawlspace',
      'Basement-Conditioned', 'Basement-Unconditioned',
      'Conditioned-Space', 'Exterior-Wall'
    ]));

alter table public.projects
  drop constraint if exists projects_supply_duct_insulation_r_value_check;
alter table public.projects
  add constraint projects_supply_duct_insulation_r_value_check
    check (supply_duct_insulation_r_value is null or supply_duct_insulation_r_value >= 0);

comment on column public.projects.supply_duct_location is
  'Where the supply ducts run, project-wide (same values as rooms.duct_location). Rooms inherit it unless they carry their own override.';
comment on column public.projects.supply_duct_insulation_r_value is
  'Supply duct insulation R-value, project-wide. Rooms inherit it unless they carry their own override.';
comment on column public.projects.supply_duct_confirmed_at is
  'When a person confirmed the project supply duct setting in Rooms & Envelope. Null = not confirmed (a pre-fill from the attic type does not count).';
