# Extraction pipeline audit — Takeoff Pipeline v2, STEP 0

Written for: engineers continuing the floor-plan-extraction rebuild described in
`REFERENCE-DOCS/summit-takeoff-pipeline-claude-code-prompt.md`. Read-only audit,
no application code changed. `lib/pdfRoomGeometry.ts` was read in full but not
modified — it is explicitly halted, uncommitted work, off-limits to touch in
this pass.

## 1. Pipeline map (current, shipped behavior)

**Entry point:** `app/api/drawings/extract/route.ts`, `POST`, body `{ drawingId }`.

1. Loads the `drawings` row (`id, project_id, file_name, file_path, file_type`)
   and the project's `building_front_faces` (resolved to a `KnownBuildingOrientation`
   via `lib/orientation.ts`'s `resolveOrientation` when it's a cardinal direction —
   `lib/constants/compass.ts`'s `isCardinalCompass`).
2. Downloads the raw file from the `drawings` Supabase Storage bucket.
3. **Confirmed: the whole file is sent to Claude in one call, every page included.**
   For a PDF: one `{ type: "document", source: { type: "base64", media_type:
   "application/pdf", data: base64 } }` content block containing the *entire*
   PDF (every page) — not split, not pre-rendered to images, not paginated. For
   an image upload: one `{ type: "image", ... }` block (single page by
   definition). `lib/pdfTextExtraction.ts`'s `extractPdfPageTexts` separately
   extracts the PDF's embedded text layer (if any) and appends it as a plain
   text block alongside the document block — best-effort, not a substitute for
   the vision read.
4. The model is asked, in one `claude-sonnet-4-6` streaming call (`max_tokens:
   32000`), to review **every page** (`buildExtractionPrompt` in
   `lib/drawingExtraction.ts`, 1668 lines — the prompt opens with "Review EVERY
   page before responding. Do not skip a page...") and return one large JSON
   object: `orientation`, `sheets[]` (one per reviewed page/sheet — sheet
   number, title, revision, scale text, source authority, front-anchor page
   edge), `building_envelope` (15 fields, each `{ value, unresolved, reason?,
   source_sheet?, certainty? }`), `rooms[]` (one per labeled room — name, floor
   area, 8 wall-length fields, 8 window-area fields, window/door counts,
   `room_position` as a normalized **bounding box** `{x_norm, y_norm,
   width_norm, height_norm}`, duct fields, ceiling height, `unresolved`/`reason`),
   plus `window_schedule`, `door_schedule`, `hvac_equipment`, `hvac_zoning`,
   `square_footage_summary`, `water_heaters`, `revisionConcern`.
5. Deterministic post-processing in `route.ts`, in order:
   `computeCompassWallLengthsFromPageAxes` (rotates page-relative wall
   lengths into compass lengths when orientation is known — pure code, no
   model math) → `deriveFloorAreaFromPageDimensions` → `applyDuctFallbackDefaults`
   → `flagWaterHeaterLoadRisk` → `flagRoomCeilingHeightConflicts` →
   `flagWindowScheduleForVerification` → `verifyEnvelopeConflictDisclaimers` →
   `flagCeilingInsulationRValueConflicts`.
6. A conditional, narrow **follow-up call** (`roomsNeedingCeilingHeightFollowUp`
   / `sheetsNeedingInsulationCalloutFollowUp` detect specific silent-gap
   patterns; `buildFollowUpPrompt` asks only about those; `mergeFollowUpResponse`
   merges the answer back in). Best-effort, swallowed on failure.
7. `collectUnresolvedItems(extraction)` walks the whole structure and builds
   the flat `unresolved_items: string[]` — this **is** the UNRESOLVED mechanism;
   there is no separate review system. Items come from: `orientation.detected
   === false`; any `building_envelope.*.unresolved`; any room's own
   `unresolved`; a room's `duct_location`/`duct_insulation_r_value`/
   `room_position`/`windows` sub-field `unresolved`; `room.floor_area_sqft ==
   null`; a room with a floor area but no wall length on any side; any
   unresolved water heater; one summary item if `window_schedule` is
   non-empty (every window-schedule row is unconditionally unresolved by
   construction); one item if `revisionConcern` is set.
8. Writes `drawings.{extracted_data, unresolved_items, extraction_status:
   'completed', extraction_error: null, extraction_completed_at}`.
9. **Auto floor-plan-page detection** (added this session, Phase/pipeline-fix
   work): `detectUnambiguousFloorPlanPage` checks every completed drawing in
   the project; if exactly one page anywhere has `rooms.length > 0`, it
   auto-sets that drawing's `floor_plan_page_number` — never overrides an
   existing human pick. This only decides which page the *report* renders as
   the floor-plan image; it does not gate whether a drawing's room data gets
   applied (see §4).
10. Appends an audit row to `drawing_extraction_history` (`drawing_id,
    project_id, extracted_data, unresolved_items, extraction_completed_at`) —
    a second, non-transactional write; failure here is logged, not surfaced.
11. Returns `{ extraction, unresolvedItems }`.

**Where room data actually reaches the project (separate from extraction):**
`components/manual-j-workflow.tsx`'s `autoApplyExtractionImpl` (runs
automatically on entering the Rooms & Envelope pipeline stage) calls
`lib/extractionApply.ts`'s `orderDrawingsForApply` (every `completed` drawing
with non-null `extracted_data`, floor-plan-marked one first) and, per drawing,
`buildEnvelopeAndRoomsForApply` + the same `applyExtractedDataImpl` the old
single-drawing "Apply to Form" button always used — bulk-insert when the
project has zero rooms, else match-by-name merge. This already covers "read
every uploaded file, apply all of them" (fixed this session, before the
takeoff-v2 task existed) — not something takeoff-v2 needs to redo, just be
aware the current merge keys on `name` (see Bug 1 below, this is exactly why
Bug 1 matters beyond cosmetics: a *misassigned* name breaks this merge too,
silently creating a duplicate room or merging data into the wrong one).

## 2. Root cause of each of the 3 bugs

### Bug 1 — room name misassignment ("Bedroom #2" stored as "Bedroom 3")

**Not a code bug in the apply path.** Confirmed by reading
`buildRoomInsertPayload` (`components/manual-j-workflow.tsx:192`) — `name:
room.name || "Untitled room"` stores the model's string byte-for-byte, no
normalization, truncation or renumbering. `normalizeRoomNameForMatch`
(`lib/fieldResolutions.ts:102`, `.replace(/#/g,"").replace(/\s+/g," ").trim().toLowerCase()`)
only strips `#`/whitespace for *matching two names together* during
re-extraction merge — it is never written back to `rooms.name` or to the
extraction's own `room.name`.

**Root cause is upstream, in the vision read itself**, and is already
diagnosed and reproduced in halted prior-art: `lib/pdfRoomGeometry.ts`'s file
header states it plainly (diagnosed 2026-08-31 against a real project,
"Schneider"): *"every room name and position was an OCR / visual estimate —
room names came out wrong ('BEDROOM #2' stored as 'Bedroom 3', 'HALLWAY' as
'WALLHALL')"*. The failure mode: one `claude-sonnet-4-6` call reads an entire
dense, multi-sheet set in a single pass and transcribes every room label from
a full-page (or full-sheet) view, where a small label competes with dozens of
other dense annotations for the model's attention. `buildExtractionPrompt`
does tell the model to transcribe `room_label_text` ("ALL text... copied
verbatim... a plain transcription task, not a judgment call") but — this is
the specific prompt-level gap — **does not** give the same explicit
verbatim/no-renumbering instruction for the `name` field itself (STEP 3 only
says "use a generic label like 'Room 1'" for the *unlabeled* case; there is no
"transcribe the label exactly, do not renumber duplicates" instruction for
`name` the way `room_label_text` has one). That gap is secondary, though — the
primary cause is reading-density/attention, which a prompt tweak alone does
not reliably fix (this is exactly what prompted the isolated-crop-OCR
approach in `pdfRoomGeometry.ts`, proven to produce correct names where the
whole-sheet read did not — see §2's pdfRoomGeometry assessment below).

### Bug 2 — rooms stored as bounding rectangles, not true wall polygons

**Confirmed: there is currently no wall-segment/polygon-tracing pipeline
anywhere in shipped code.** Every room geometry fact
(`floor_area_sqft`, `wall_north/south/east/west_len_ft`,
`wall_front/rear/left/right_len_ft`, `wall_page_horizontal/vertical_len_ft`,
window areas) is a **pure vision-model numeric estimate** per labeled room —
`lib/drawingExtraction.ts`'s `ExtractedRoom` type and `buildExtractionPrompt`'s
STEP 3/4 ask the model to *read* dimensions and *estimate* lengths/areas, with
zero geometric derivation from actual line/wall data. `room_position`
(`ExtractedRoom.room_position`) is explicitly a model-estimated **axis-aligned
bounding box** (`x_norm, y_norm, width_norm, height_norm` — "a plain visual
read of that room's bounding box on the PAGE ITSELF... For an irregular
(non-rectangular) room, estimate the bounding box that contains its whole
visible footprint") — by construction, never a polygon, and explicitly
degrades an L-shaped or irregular room to its rectangle. There is no `rooms`
table column or `drawings.extracted_data` field anywhere that stores an
ordered vertex list.

**`lib/pdfRoomGeometry.ts` (halted/uncommitted) is real, substantial,
already-validated prior art for exactly this gap**, and should be built on,
not discarded or rebuilt from scratch:

- **State:** 1547 lines. 3 commits already landed on `main` (`be1c2e6` "start
  vector room-geometry subsystem for correct pin coordinates (WIP)",
  `3ce3afc` "geometry-first room discovery + isolated-crop OCR (build 2)",
  `256ff51` "open-plan split + building-bbox reject (vector geometry build
  3)"), plus one further uncommitted iteration in the working tree ("build 4,
  2026-08-31" per its own header — structural-line isolation: double-line
  wall detection, dimension/grid-pencil rejection, dashed-division-line
  recovery) that I did not touch.
- **Compiles / self-consistent:** the build-4 additions (`doubleLineWalls`,
  `dropRegularPencils`, `mergeCollinearRuns`, `recoverDivisionLines`) are
  already wired into `isolateStructure` (line 751), which is itself the
  default structure source inside `discoverRooms`. It reads as a complete,
  internally-consistent module, not a dangling fragment.
- **Wired into the app:** **no.** `grep -rn "pdfRoomGeometry"` across the repo
  finds exactly one other reference — a comment in `lib/pinPlacement.ts`
  stating it "MUST NOT import `lib/pdfRoomGeometry.ts`" (a deliberate
  purity/layering boundary, not a usage). The module's own header says so
  explicitly: *"Not yet wired into the extraction route or the diagram."*
  It is dead code today, reachable from nothing.
- **Already validated against a real project:** the file's own header
  records real, specific results against "Schneider A3.0": `parsePageSegments`
  exactly reproduces 40,046 real vector line segments 1:1 against the app's
  own Chromium PDF render; "build 3" results: **17 of ~18 rooms recovered
  with a correct polygon AND a correct name**, including both of the exact
  names the whole-sheet read got wrong ("BEDROOM #2" / "BATHROOM #2", vs. the
  shipped pipeline's "Bedroom 3" / "Bathroom 3") — only "STAIRS" (open-plan,
  empty label run) was missed, with a documented tech-nudge fallback. The
  header also contains a literal numbered orchestration recipe for wiring
  this into the extraction route (parse → find text runs → classify dark
  strokes → `discoverRooms` → per-region isolated-crop OCR → `splitRegionByLabels`
  for compound/open-plan regions → match by normalized name) and a "KNOWN
  REMAINING WORK" list (an injectable OCR callback instead of a hardcoded
  recipe; `rooms.polygon` jsonb schema; wiring into the route, `ductPathGeometry`,
  `resolveRoomPositionSource`, `computeSheetCropViewBox`, and the report
  renderers; an explicit prompt-level verbatim-name rule for the non-vector
  fallback path; a STAIRS-class no-label fallback).
- **Confirms this is the known, already-diagnosed, intentional replacement
  for the current approach**: migration `20260831010000_drop_drawing_room_position_space.sql`
  (committed) explicitly reverts an earlier abandoned attempt (re-asking the
  vision model to estimate a bounding box against the app's own page render)
  with the comment: *"The real fix (in progress) recovers true room polygons
  from the PDF's vector wall geometry instead."* That "real fix in progress"
  is this file.

**Recommendation for STEP 1/2 of the rebuild:** treat `pdfRoomGeometry.ts` as
the foundation for Stage 3 (line classification) through Stage 6 (label
containment) of the new pipeline for **vector-capable PDFs**, rather than
building a parallel implementation. Its `pointInPolygon`/`regionToPolygon`/
`polygonArea` already match Stage 5/6's shoelace + point-in-polygon
requirements; `classifyWallSegments`/`isolateStructure`/`buildBarrierGrid`/
`bridgeDoorGaps` already match Stage 3/4's wall-vs-dimension-line
classification and door-gap bridging; `discoverRooms`/`reconstructRooms`
already match Stage 5's "rooms built as regions enclosed by walls." It has no
scale-gate stage (Stage 2) and no schedule-reconciliation stage (Stage 7) yet
— genuinely new work. For raster/scanned sheets (no usable vector content —
see §3), none of this applies; that path still needs the vision-API route
with real geometric validation of its output, per the task's own Stage 3
instruction.

### Bug 3 — room merging (dimension/extension lines treated as walls)

Since Bug 2 establishes there is **no polygon-tracing pipeline in shipped
code at all**, this bug does not describe a regression in a shipped
geometric algorithm — the shipped pipeline has no geometric algorithm to
regress. It describes **(a)** a failure mode of the single-pass whole-sheet
vision read (the model's own mental model of "which rooms are separate"
degrades on a dense sheet, the same attention-density problem as Bug 1 — not
something line-classification code could even see, since no such code runs
today), and **(b)** the specific, named failure mode the halted
`pdfRoomGeometry.ts` work was built to solve for vector-capable sheets, and
appears to have solved: build-4's "Structural-line isolation" section
(`lib/pdfRoomGeometry.ts:438` onward, see Bug 2 above) states the exact
mechanism explicitly — *"A column-grid line, a dimension / extension / leader
line, a title-block rule, a schedule rule — all single strokes — have no
co-terminating partner that close, so they fall out for free"* — i.e. a wall
is only accepted when it is a genuine **double line** a plausible
wall-thickness apart (`doubleLineWalls`), with a second pass
(`dropRegularPencils`) specifically dropping families of ≥4 regularly-spaced
parallel strokes (dimension ladders and column grids) by pitch alone. This is
already the right structural approach for Stage 3's wall-vs-dimension-line
classification requirement, for vector sheets. No corresponding mechanism
exists yet for raster/scanned sheets (the vision-API fallback path has no
geometric sanity check on its own `room_position`/wall-length output today —
Stage 3's "Never accept vision coordinates without a geometric sanity check"
requirement is new work for that path either way).

## 3. Vector vs. raster PDF check

`pdfjs-dist` is **not a direct `package.json` dependency**, but it resolves
and loads cleanly (`node_modules/pdfjs-dist/legacy/build/pdf.mjs` exists) as
a transitive dependency, and `lib/pdfRoomGeometry.ts` and
`lib/pdfTextExtraction.ts` already both load it this way (`createRequire` +
`import(req.resolve(...))`, matching Node's ESM resolution in both dev and
the server bundle) — add it as an explicit direct dependency in STEP 1 rather
than continuing to rely on it being pulled in transitively.

**No real architectural drawing-set PDF exists locally in this repo** — a
real limitation worth flagging up front. `REFERENCE-DOCS/` holds exactly two
PDFs, both completed Manual J/S **reports** for the same address (per
standing project memory, ground-truth validation material, not a drawing
set to extract from), plus one `.jpg` and no other PDFs anywhere in the repo
outside `node_modules`. I ran a throwaway pdfjs `getOperatorList` check
(stroke/curve/fill/image op counts per page, saved under the session
scratchpad, not the repo) against both:

| File | Pages checked | Result |
|---|---|---|
| `4308 Vivian Street.pdf` | 3 of 16 | **Raster-dominant** — each page is ~1 embedded image XObject plus a handful of ops, effectively zero stroke/curve geometry. A scanned/flattened report. |
| `MJS - 4308 Vivian Street.pdf` | 1 of 1 | **Raster-dominant** — same pattern, 1 image XObject, no vector strokes. |

Both are consistent with being scanned or print-flattened documents, not
CAD exports — unsurprising since neither is a drawing set.

I attempted to extend the same check against real, already-uploaded
**drawing-set** PDFs in the live Supabase `drawings` table (several are
referenced throughout this project's history — "Schneider," "Kinsela" — and
would be the actual evidence this check needs), but this audit runs in a
sandboxed subprocess with no outbound network access (`curl` to the
project's own `*.supabase.co` host fails DNS resolution here) — that
cross-check needs to run from a context with real network access, not this
one. In its place, `lib/pdfRoomGeometry.ts`'s own header already records a
genuine, specific, already-measured result against one such real set
("Schneider A3.0"): `parsePageSegments` recovered **~11,600 real path
constructions, ~40,046 real line segments**, verified 1:1 against the app's
own Chromium render of the same page — i.e. **that real drawing set is
vector-rich, not raster**, and the existing halted module already proves the
vector-operator-list path has real data to work with, at least for this one
real set. Whether that generalizes nationwide (the task's own "any drawing
set from any architect anywhere in the US" standard) is not established by
one data point — Stage 3's instruction to support both vector and raster
sheets, with the vision-API path as a real (not vestigial) fallback for
scanned sheets, should be treated as the default assumption until more real
sets are checked with real network access.

## 4. Existing tables/columns to reuse, not duplicate

(Column lists below are the full lists where findable in a migration file;
`drawings`/`rooms` predate this repo's migration history — no `CREATE TABLE`
for either exists in `supabase/migrations/*.sql`, confirmed by grep; their
current columns were instead reconstructed from the app's own typed
`DRAWING_COLUMNS`/`ROOM_COLUMNS` selects plus every `ALTER TABLE` touching
them. A live `information_schema` check would be the authoritative source
before STEP 1's migration — not done here, no network access, see §3.)

- **`drawings`** (`lib/drawingExtraction.ts`'s `DrawingRow`/`DRAWING_COLUMNS`,
  plus `extraction_completed_at`, `extraction_error` jsonb, confirmed from
  `route.ts`'s own update calls): `id, project_id, file_name, file_path,
  file_type ('pdf'|'image'), extraction_status ('pending'|'completed'|'failed'),
  extracted_data jsonb, unresolved_items text[], applied_to_field_data bool,
  extraction_error jsonb, extraction_completed_at timestamptz,
  floor_plan_page_number int`. This is the natural home for the new
  `discipline`/`classification_confidence`/`has_vector_content` columns STEP
  1 wants for a **sheet index**, OR those belong on a new child table
  (`drawing_sheets`, one row per page) since `drawings` is currently
  one-row-per-*file*, not per-page — the task's own schema already proposes
  `drawing_sheets` for this reason; this table is the FK parent
  (`drawing_sheets.file_id` → `drawings.id`).
- **`drawing_extraction_history`** (migration
  `20260813172100_add_drawing_extraction_history.sql`): `drawing_id,
  project_id, extracted_data jsonb, unresolved_items text[],
  extraction_completed_at` — already a per-run audit log, the closest
  existing analog to the new `extraction_runs` table. Reuse the pattern
  (one row per run) rather than duplicating a second audit mechanism;
  `extraction_runs` as specified (pipeline_version, sheet_ids, status,
  summary) is a genuinely different shape (per-run summary vs. per-run full
  snapshot) and can coexist, FK'd from here.
- **`rooms`** (`manual-j-workflow.tsx`'s `ROOM_COLUMNS`, reconstructed from
  every `ALTER TABLE rooms`): `id, project_id, name, level, floor_area_sqft,
  ceiling_height_ft, ceiling_exposed, floor_exposed, is_conditioned,
  is_bedroom, room_type, occupant_count, sensible_gain_override,
  latent_gain_override, duct_location, duct_insulation_r_value, duct_source,
  duct_confidence, zone_id, wall_north/south/east/west_len_ft,
  wall_front/rear/left/right_len_ft, wall_north/south/east/west_exposure_type,
  window_north/south/east/west_area_sqft, window_front/rear/left/right_area_sqft,
  door_count, position_x_norm, position_y_norm, position_source_drawing_id,
  position_source_page_number, required_cfm`. No polygon/vertex column
  exists — this is exactly the gap the task's `room_polygons` (or "extend
  rooms") item targets. `position_source_drawing_id`/`position_source_page_number`
  are the closest existing provenance precedent (which drawing+page a fact
  came from) — the new provenance columns (`source_sheet_id`, `source_bbox`,
  `extraction_method`, `confidence`, `extraction_run_id`, `extracted_at`)
  should follow this exact naming shape for consistency, not invent a
  parallel convention.
- **`zones`** (migration `20260810213714_add_zones.sql`, `ZONE_COLUMNS` in
  `manual-j-workflow.tsx`): `id, project_id, name, ahu_label, created_at,
  selected_equipment_id, selected_air_handler_equipment_id,
  equipment_selection_notes, ahu/return/condenser_position_x_norm,
  ahu/return/condenser_position_y_norm, ahu/return/condenser_position_source_drawing_id,
  ahu/return/condenser_position_source_page_number, corridor_graph` — not
  directly relevant to wall/opening/polygon storage, but the
  `*_position_source_drawing_id`/`*_position_source_page_number` pattern here
  is the same provenance precedent noted above, applied three more times;
  confirms it's the house style to follow, not a one-off.
- **`duct_runs`** (migration `20260811014540_add_manual_d.sql`): exists, not
  directly relevant to this rebuild (task explicitly excludes Manual D).
- **No existing table for walls, openings (windows/doors as geometry, as
  opposed to the reference-only `window_schedule`/`door_schedule` JSON
  arrays living inside `drawings.extracted_data`), or sheet-level
  scale/classification metadata.** These are genuinely new
  (`wall_segments`, `opening_detections`, `sheet_scale_calibrations`,
  `drawing_sheets`), per the task's own STEP 1 list — confirmed, not assumed.
- **`field_resolutions`** (migration `20260810195313_add_field_resolutions.sql`)
  is the existing, single UNRESOLVED review/accept-override mechanism
  (`resolutionKey`, `latestResolutions` in `lib/fieldResolutions.ts`) — the
  task's Stage 9 ("reuses the existing UNRESOLVED workflow... do not invent a
  parallel review system") should key new per-wall/per-polygon/per-opening
  unresolved items into this same table, the same way room/envelope/duct
  fields already do, not a new table.
- **`calculation_snapshots`** (migration
  `20260811220615_add_calculation_snapshots.sql`) is the existing
  finalize/freeze/revision mechanism (`projects.finalized_at`, snapshot
  versioning) — Stage 10's "finalized project → new numbered revision"
  requirement should hang off this exactly as Finalize/Revise already do
  (`lib/pipeline.ts`), not a new freeze path.

## Summary for STEP 1 planning

- Bug 1 root cause: whole-sheet single-pass vision read, `app/api/drawings/extract/route.ts`
  + `buildExtractionPrompt` in `lib/drawingExtraction.ts` — not a code
  transformation bug.
- Bug 2 root cause: no polygon pipeline exists; `ExtractedRoom.room_position`
  (`lib/drawingExtraction.ts`) is a model-estimated bounding box by
  construction. `lib/pdfRoomGeometry.ts` (halted, read-only this pass) is
  real, validated (Schneider: 17/18 rooms, correct names and polygons),
  unwired prior art that should be the foundation for the vector-sheet path,
  not discarded.
- Bug 3 root cause: no line-classification stage exists in shipped code;
  `lib/pdfRoomGeometry.ts`'s build-4 double-line-wall + regular-pencil
  rejection already solves this for vector sheets, unwired.
- Vector/raster: both local REFERENCE-DOCS PDFs are raster-only reports (not
  drawing sets); the only real drawing-set evidence available (Schneider, via
  `pdfRoomGeometry.ts`'s own recorded results) is vector-rich. No network
  access in this audit pass to check further live-uploaded sets directly —
  flagged as a real gap, not silently assumed away.
- Existing schema: `drawings`, `rooms`, `zones`, `drawing_extraction_history`,
  `field_resolutions`, `calculation_snapshots` all exist and should be
  extended/reused per the mapping above; `drawing_sheets`, `wall_segments`,
  `room_polygons`/polygon column, `opening_detections`,
  `sheet_scale_calibrations`, `extraction_runs` are genuinely new.
