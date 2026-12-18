-- Takeoff Pipeline v2 (floor-plan extraction rebuild), STEP 1 schema.
-- See REFERENCE-DOCS/summit-takeoff-pipeline-claude-code-prompt.md and
-- docs/extraction-pipeline-audit.md (STEP 0 audit, commit c269457) for the
-- full context: the current pipeline asks a vision model to eyeball an
-- entire dense sheet in one pass and report room name/area/wall-lengths
-- as numbers it estimated, with zero geometric derivation - this is the
-- root cause of all 3 bugs the rebuild targets (room name misassignment,
-- bounding-rectangle rooms, dimension lines mistaken for walls).
-- lib/pdfRoomGeometry.ts (committed, unwired prior art) already recovers
-- true wall/room polygons from a vector PDF's own line geometry; this
-- migration adds the tables that work needs once it's wired into a real
-- pipeline, plus the sheet-index/scale-gate/schedule-reconciliation
-- tables the task also calls for.
--
-- Design decisions made without stopping to ask (per STEP "AUTONOMY" -
-- record each decision and its reason here for review):
--
-- 1. No new `room_polygons` table - extends `rooms` instead, per the
--    task's own "(or extend the existing rooms table)" option. `rooms`
--    already carries this app's one existing per-field provenance
--    precedent (position_source_drawing_id / position_source_page_number,
--    see 20260825090000_add_duct_routing_positions.sql) - the new
--    provenance columns below (polygon_source_sheet_id /
--    polygon_extraction_run_id / polygon_extracted_at) follow that exact
--    naming shape, `polygon_`-prefixed so they don't collide with the
--    differently-scoped position_*/duct_confidence provenance that
--    already exists on this table.
--
-- 2. project_id is denormalized directly onto every new table below
--    (drawing_sheets, sheet_scale_calibrations, wall_segments,
--    opening_detections, extraction_runs), even though most of them have
--    a more specific parent (sheet_id -> drawing_sheets -> project_id).
--    This matches drawing_extraction_history's exact precedent and its
--    own stated reason (20260813172100_add_drawing_extraction_history.sql):
--    "to match the existing field_resolutions RLS pattern exactly - same
--    shape, same access-control functions... not a new pattern invented
--    for this table." Every RLS policy below is the identical "Access X
--    via project access" shape used by zones / field_resolutions /
--    drawing_extraction_history (confirmed live pattern, not guessed).
--
-- 3. text + CHECK constraints for every enum-shaped column (classification,
--    wall_type, opening type, extraction_method, calibration status), not
--    a native Postgres ENUM type - confirmed zero `CREATE TYPE ... AS ENUM`
--    anywhere in this repo's migration history; text+CHECK is the
--    established house style (e.g. run_type/duct_shape on duct_runs,
--    building_front_faces on projects).
--
-- 4. Confidence columns (0-1 scale) all get the same
--    `check (col is null or (col >= 0 and col <= 1))` shape already used
--    by rooms.duct_confidence (20260810210059_add_ducts.sql).
--
-- 5. Wall centerline geometry (wall_segments) is stored as flat numeric
--    columns (start_x_norm/start_y_norm/end_x_norm/end_y_norm, plus the
--    _ft equivalents), not jsonb - this mirrors the existing
--    position_x_norm/position_y_norm convention for simple coordinate
--    pairs (as opposed to jsonb, which this schema already uses for
--    genuinely variable-shaped blobs: corridor_graph, snapshot_data,
--    supply_takeoff_sizes). The _norm naming and start/end-point shape
--    also match lib/pdfRoomGeometry.ts's own NormSegment type
--    (x1,y1,x2,y2 in normalized [0,1] page space) exactly on purpose -
--    that module is the intended source of these rows for vector sheets.
--    bbox-shaped facts (wall_segments.bbox, opening_detections.source_bbox,
--    rooms.label_bbox, sheet_scale_calibrations.dimension_check_source_bbox)
--    stay jsonb ({x0,y0,x1,y1}) since a bbox has no query need either,
--    same reasoning as the existing jsonb blobs above.
--
-- 6. `extraction_method`/`source_bbox`/`source_sheet_id` are NOT added as
--    a second, separately-named set of columns on sheet_scale_calibrations
--    / wall_segments / opening_detections where an equivalent-purpose
--    column already exists under a more specific name:
--      - sheet_id (all three) already IS the source-sheet pointer - not
--        duplicated as a second `source_sheet_id` column.
--      - wall_segments.detection_method already IS its extraction_method
--        equivalent (more specific naming - e.g. 'double_line_vector' vs
--        the generic vector/vision/ocr/field_entry set) - not duplicated.
--      - wall_segments.bbox already IS its source_bbox equivalent - not
--        duplicated.
--    opening_detections has no equivalent of its own, so it gets a plain
--    source_bbox + extraction_method per the task's generic list.
--    sheet_scale_calibrations is a derived-from-the-whole-sheet judgment
--    (three independent methods compared against each other), not a
--    single-location fact, so it gets no source_bbox at all - there is no
--    one location for "the sheet's scale" to point to; confirmed_by /
--    confirmed_at already cover its own human-review provenance.
--    All three do get extraction_run_id + extracted_at (which pipeline
--    run produced/confirmed this row) since nothing else on any of them
--    captures that.
--
-- 7. extraction_confidence_threshold lives directly on `organizations`
--    (confirmed: no existing org-settings table exists anywhere in this
--    schema - organizations IS the one org-scoped table, per
--    20260809180000_base_schema_organizations_profiles.sql - adding a new
--    single-purpose settings table for one numeric value would be a
--    parallel mechanism this app doesn't otherwise have). Default 0.75:
--    conservative enough to route a genuinely uncertain geometric read to
--    UNRESOLVED, permissive enough that a documented, high-certainty fact
--    (the common case once the vector-geometry path is wired in) isn't
--    flagged by default on an org's first day. An admin can tune it per
--    org; Stage 9 (review integration) reads it, not hardcodes it.
--
-- 8. opening_detections.schedule_row_id has no FK target: confirmed
--    (STEP 0 audit, docs/extraction-pipeline-audit.md) that window/door
--    schedule rows today live only inside drawings.extracted_data jsonb
--    (ExtractedWindowScheduleEntry/ExtractedDoorScheduleEntry), not their
--    own table with real primary keys - the task's "schedule reconciliation"
--    (Stage 7) is new application logic this migration doesn't attempt to
--    pre-design a schema for. Left as a plain nullable text column (not
--    uuid) so it can hold whatever identifier Stage 7's reconciliation
--    code ends up using (a jsonb array index, a synthesized key) without
--    this migration guessing that shape now. Flagged, not silently decided
--    as final - worth a real FK once Stage 7 exists.
--
-- UNCERTAIN / not resolved here, flagged rather than guessed past:
--   - page_index: the task's own STEP 1 wording says "page_index" (vs.
--     the existing drawings/pdfRoomGeometry convention of 1-indexed
--     "page_number" - see drawings.floor_plan_page_number,
--     ExtractedSheet.page_number). Named exactly as the task specifies
--     here; whichever indexing convention Stage 1's application code
--     actually uses (0- or 1-indexed) needs to be documented at the call
--     site, not assumed by this migration - a mismatch here would be a
--     silent off-by-one, not a schema problem.
--   - gross_area_sqft / net_area_sqft vs. the EXISTING floor_area_sqft:
--     this migration does not change what floor_area_sqft means or what
--     reads it (computeManualJ and every existing consumer keep using it
--     unchanged) - see comment on rooms.net_area_sqft below for the
--     intended relationship once Stage 5 is wired in. Not resolved here:
--     whether Manual J should eventually switch to reading net_area_sqft
--     instead of floor_area_sqft is an application-layer decision for a
--     later step, explicitly out of scope per the task's own "do not
--     touch Manual D, Manual S... or report layout" instruction (Manual J
--     itself isn't named in that exclusion list, but changing its input
--     wiring is exactly the kind of later-step change the task says this
--     pass must not make).

-- ---------------------------------------------------------------------
-- 0. Org-level setting
-- ---------------------------------------------------------------------

alter table public.organizations
  add column if not exists extraction_confidence_threshold numeric not null default 0.75
    check (extraction_confidence_threshold >= 0 and extraction_confidence_threshold <= 1);

comment on column public.organizations.extraction_confidence_threshold is
  'Stage 9 review-integration threshold (0-1): an extracted value with confidence below this, or any stage 2-8 conflict, surfaces in the existing UNRESOLVED workflow instead of auto-applying. Default 0.75, tunable per org.';

-- ---------------------------------------------------------------------
-- 1. extraction_runs - one row per pipeline run over a project's drawings
-- ---------------------------------------------------------------------

create table public.extraction_runs (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  pipeline_version text not null,
  sheet_ids uuid[] not null default '{}',
  status text not null default 'running'
    check (status = any (array['running', 'completed', 'failed'])),
  summary jsonb,
  created_at timestamptz not null default now()
);

create index on public.extraction_runs (project_id, started_at desc);

alter table public.extraction_runs enable row level security;

create policy "Access extraction runs via project access"
on public.extraction_runs
for all
using (
  exists (
    select 1 from public.projects
    where projects.id = extraction_runs.project_id
      and projects.org_id = public.get_my_org_id()
      and (
        public.get_my_role() = any (array['admin', 'estimator'])
        or projects.created_by = auth.uid()
      )
  )
);

-- ---------------------------------------------------------------------
-- 2. drawing_sheets - one row per PAGE of an uploaded drawing file
--    (drawings/the uploaded file stays one-row-per-file; a drawing set
--    PDF commonly has many pages/sheets, each independently classified,
--    scaled, and walked through stages 2-8)
-- ---------------------------------------------------------------------

create table public.drawing_sheets (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  file_id uuid not null references public.drawings(id) on delete cascade,
  page_index integer not null,
  sheet_number text,
  sheet_title text,
  revision text,
  revision_date text,
  classification text not null default 'other'
    check (classification = any (array[
      'floor_plan', 'elevation', 'section', 'window_schedule', 'door_schedule',
      'mechanical', 'detail', 'spec', 'cover', 'other'
    ])),
  classification_confidence numeric
    check (classification_confidence is null or (classification_confidence >= 0 and classification_confidence <= 1)),
  has_vector_content boolean,
  extraction_method text
    check (extraction_method is null or extraction_method = any (array['vector', 'vision', 'ocr', 'field_entry'])),
  extraction_run_id uuid references public.extraction_runs(id) on delete set null,
  extracted_at timestamptz,
  created_at timestamptz not null default now(),
  unique (file_id, page_index)
);

create index on public.drawing_sheets (project_id);
create index on public.drawing_sheets (file_id);

comment on column public.drawing_sheets.classification_confidence is
  'Stage 1 sheet-index confidence. Low confidence -> UNRESOLVED per the task spec ("Sheets classified with low confidence become UNRESOLVED and are not silently skipped"), not silently defaulted to "other".';

alter table public.drawing_sheets enable row level security;

create policy "Access drawing sheets via project access"
on public.drawing_sheets
for all
using (
  exists (
    select 1 from public.projects
    where projects.id = drawing_sheets.project_id
      and projects.org_id = public.get_my_org_id()
      and (
        public.get_my_role() = any (array['admin', 'estimator'])
        or projects.created_by = auth.uid()
      )
  )
);

-- ---------------------------------------------------------------------
-- 3. sheet_scale_calibrations - Stage 2's hard gate, one row per
--    floor-plan sheet (not every sheet needs a scale - only ones stage 5
--    onward will measure real-world distances from)
-- ---------------------------------------------------------------------

create table public.sheet_scale_calibrations (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  sheet_id uuid not null references public.drawing_sheets(id) on delete cascade,
  stated_scale_text text,
  stated_ratio numeric,
  scale_bar_ratio numeric,
  dimension_check_ratio numeric,
  dimension_check_source_bbox jsonb,
  agreed_ratio numeric,
  max_disagreement_pct numeric,
  status text not null default 'unresolved'
    check (status = any (array['confirmed', 'unresolved'])),
  confirmed_by uuid references public.profiles(id) on delete set null,
  confirmed_at timestamptz,
  extraction_run_id uuid references public.extraction_runs(id) on delete set null,
  extracted_at timestamptz,
  created_at timestamptz not null default now(),
  unique (sheet_id)
);

comment on table public.sheet_scale_calibrations is
  'Stage 2 hard gate. status=unresolved blocks stages 3-8 for that sheet per the task spec - application code must check this before running line classification on a sheet, not just display it.';

alter table public.sheet_scale_calibrations enable row level security;

create policy "Access sheet scale calibrations via project access"
on public.sheet_scale_calibrations
for all
using (
  exists (
    select 1 from public.projects
    where projects.id = sheet_scale_calibrations.project_id
      and projects.org_id = public.get_my_org_id()
      and (
        public.get_my_role() = any (array['admin', 'estimator'])
        or projects.created_by = auth.uid()
      )
  )
);

-- ---------------------------------------------------------------------
-- 4. wall_segments - Stage 3/4 output (one row per detected wall
--    centerline run, both for vector-derived and vision-derived sheets)
-- ---------------------------------------------------------------------

create table public.wall_segments (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  sheet_id uuid not null references public.drawing_sheets(id) on delete cascade,
  -- centerline endpoints, normalized [0,1] page space (matches
  -- lib/pdfRoomGeometry.ts's NormSegment x1/y1/x2/y2 convention exactly)
  start_x_norm numeric not null,
  start_y_norm numeric not null,
  end_x_norm numeric not null,
  end_y_norm numeric not null,
  -- same centerline, converted to feet once a confirmed scale exists
  -- (sheet_scale_calibrations.agreed_ratio) - null until that conversion
  -- has run.
  start_x_ft numeric,
  start_y_ft numeric,
  end_x_ft numeric,
  end_y_ft numeric,
  thickness_in numeric,
  wall_type text not null default 'unknown'
    check (wall_type = any (array['exterior', 'interior', 'unknown'])),
  orientation_deg numeric,
  compass_orientation text
    check (compass_orientation is null or compass_orientation = any (array['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'])),
  detection_method text
    check (detection_method is null or detection_method = any (array['vector', 'vision', 'ocr', 'field_entry'])),
  confidence numeric
    check (confidence is null or (confidence >= 0 and confidence <= 1)),
  bbox jsonb,
  extraction_run_id uuid references public.extraction_runs(id) on delete set null,
  extracted_at timestamptz,
  created_at timestamptz not null default now()
);

create index on public.wall_segments (project_id);
create index on public.wall_segments (sheet_id);

comment on column public.wall_segments.detection_method is
  'This column IS wall_segments'' extraction_method - not duplicated under a second name. ''vector'' = lib/pdfRoomGeometry.ts''s isolateStructure/doubleLineWalls; ''vision''/''ocr''/''field_entry'' for the raster-sheet and manual-correction paths.';

alter table public.wall_segments enable row level security;

create policy "Access wall segments via project access"
on public.wall_segments
for all
using (
  exists (
    select 1 from public.projects
    where projects.id = wall_segments.project_id
      and projects.org_id = public.get_my_org_id()
      and (
        public.get_my_role() = any (array['admin', 'estimator'])
        or projects.created_by = auth.uid()
      )
  )
);

-- ---------------------------------------------------------------------
-- 5. opening_detections - Stage 7 (windows/doors + schedule
--    reconciliation)
-- ---------------------------------------------------------------------

create table public.opening_detections (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  sheet_id uuid not null references public.drawing_sheets(id) on delete cascade,
  room_id uuid references public.rooms(id) on delete set null,
  wall_segment_id uuid references public.wall_segments(id) on delete set null,
  type text not null check (type = any (array['window', 'door'])),
  tag_text_exact text,
  -- No FK target: window/door schedule rows live only in
  -- drawings.extracted_data jsonb today (ExtractedWindowScheduleEntry /
  -- ExtractedDoorScheduleEntry), not their own table - see the
  -- decision-8 note above. Holds whatever identifier Stage 7's
  -- reconciliation logic uses once it exists.
  schedule_row_id text,
  width_in numeric,
  height_in numeric,
  u_factor numeric,
  shgc numeric,
  confidence numeric
    check (confidence is null or (confidence >= 0 and confidence <= 1)),
  extraction_method text
    check (extraction_method is null or extraction_method = any (array['vector', 'vision', 'ocr', 'field_entry'])),
  source_bbox jsonb,
  extraction_run_id uuid references public.extraction_runs(id) on delete set null,
  extracted_at timestamptz,
  created_at timestamptz not null default now()
);

create index on public.opening_detections (project_id);
create index on public.opening_detections (sheet_id);
create index on public.opening_detections (room_id);

alter table public.opening_detections enable row level security;

create policy "Access opening detections via project access"
on public.opening_detections
for all
using (
  exists (
    select 1 from public.projects
    where projects.id = opening_detections.project_id
      and projects.org_id = public.get_my_org_id()
      and (
        public.get_my_role() = any (array['admin', 'estimator'])
        or projects.created_by = auth.uid()
      )
  )
);

-- ---------------------------------------------------------------------
-- 6. rooms - extend with true-polygon geometry (Stage 5/6/8), in place
--    of the room_polygons table the task offers as an alternative.
--    Does NOT touch, rename, or drop any existing column - floor_area_sqft
--    keeps meaning exactly what it means today (the model's/a human's
--    best area figure, whatever its source) and every existing reader of
--    it (computeManualJ, reports, etc.) is unaffected by this migration.
-- ---------------------------------------------------------------------

alter table public.rooms
  add column if not exists polygon jsonb,
  add column if not exists gross_area_sqft numeric,
  add column if not exists net_area_sqft numeric,
  add column if not exists perimeter_ft numeric,
  add column if not exists exterior_wall_length_by_orientation jsonb,
  add column if not exists label_text_exact text,
  add column if not exists label_bbox jsonb,
  add column if not exists room_number_text text,
  add column if not exists volume_cuft numeric,
  add column if not exists polygon_confidence numeric,
  add column if not exists polygon_source_sheet_id uuid references public.drawing_sheets(id) on delete set null,
  add column if not exists polygon_extraction_run_id uuid references public.extraction_runs(id) on delete set null,
  add column if not exists polygon_extracted_at timestamptz;

alter table public.rooms
  add constraint rooms_polygon_confidence_check
    check (polygon_confidence is null or (polygon_confidence >= 0 and polygon_confidence <= 1));

comment on column public.rooms.polygon is
  'Ordered [x,y] vertex list in FEET, closed ring, ground truth once Stage 5 (lib/pdfRoomGeometry.ts''s discoverRooms/regionToPolygon) is wired in. NULL for any room that still only has the legacy vision-model estimate - do not assume non-null.';
comment on column public.rooms.gross_area_sqft is
  'Shoelace area of polygon INCLUDING half-wall thickness (outer face to outer face). Distinct from net_area_sqft (inside-face area) and from the existing floor_area_sqft, which this migration does not change the meaning of or redirect any reader away from.';
comment on column public.rooms.net_area_sqft is
  'Shoelace area of polygon from INSIDE wall faces only - the figure Manual J''s own area-based loads conceptually want, per ACCA convention. Not yet wired as computeManualJ''s input (that switch is a later-step application decision, out of scope for this schema migration) - floor_area_sqft remains the live input until that decision is made.';
comment on column public.rooms.exterior_wall_length_by_orientation is
  'jsonb map, e.g. {"N": 12.0, "S": 12.0, "E": 16.0, "W": 16.0} - feet of EXTERIOR wall per compass orientation, derived from polygon + wall_segments.wall_type/compass_orientation. Distinct from the existing wall_north_len_ft/etc. columns (which predate true polygons and mix exterior/interior indiscriminately per side).';
comment on column public.rooms.label_text_exact is
  'The room name/number text exactly as drawn, zero normalization/renumbering/dedup-suffixing (Stage 6 requirement - "Bedroom #2" stays "Bedroom #2"). The existing rooms.name column is a separate, possibly-edited working value app code already reads everywhere; this is the untouched source-of-truth transcription for audit/comparison.';

-- ---------------------------------------------------------------------
-- End of migration. Every table above gets its own RLS policy, matching
-- the existing "Access X via project access" shape used by zones /
-- field_resolutions / drawing_extraction_history - no table is left
-- without row level security enabled.
-- ---------------------------------------------------------------------
