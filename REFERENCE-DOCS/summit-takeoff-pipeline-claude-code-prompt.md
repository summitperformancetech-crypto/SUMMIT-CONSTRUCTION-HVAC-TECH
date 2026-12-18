# CLAUDE CODE PROMPT — Summit Floor-Plan Extraction Rebuild (Takeoff Pipeline v2)

Paste everything below this line into Claude Code, from the repo root `/Users/JohnHarper/Documents/summit-hvac/`.

---

## ROLE AND CONTEXT

You are working on Summit, an ACCA-compliant HVAC load calculation and system design SaaS (Next.js/Turbopack, Supabase with RLS, Anthropic vision API). Summit reads uploaded architectural drawing sets and extracts the structured data that feeds Manual J, D and S.

This task rebuilds the **floor-plan extraction step** of the existing build sequence. It is a corrective rebuild of the current step, not a new feature. Do not touch any later step in `SUMMIT-BUILD-SEQUENCE.md`, and do not touch Manual D, Manual S, the equipment catalog, or report layout.

### Bugs this task must eliminate (regression tests required for each)

1. **Room name misassignment.** For example, "Bedroom #2" on the drawing is stored as "Bedroom 3". Room labels must be stored exactly as drawn and attached to the correct room.
2. **Rooms stored as bounding rectangles instead of true wall polygons.**
3. **Room merging.** Polygon tracing currently treats dimension lines and extension lines as walls, so adjacent rooms merge or boundaries leak.

### Industry method being adopted

Togal, Bobyard and ConstructConnect all follow this order: sheet index, then a scale gate, then walls detected as parallel line pairs, then rooms built as regions enclosed by walls, then labels assigned by containment, then openings reconciled against schedules, then human review by confidence score. Summit adopts this method and adds full per-value provenance, which none of them publish.

## STANDING PRINCIPLES (NON-NEGOTIABLE, APPLY TO EVERY LINE OF CODE)

- **Traceability.** Every extracted value stores: what it is, the source sheet (sheet id, sheet number, revision), the location on the sheet (bounding box in sheet coordinates), the extraction method (`vector`, `vision`, `ocr`, `field_entry`), confidence (0–1), the extraction run id, a timestamp, and which calc it feeds.
- **Drawing authority.** When a dimensioned drawing exists, extracted values are authoritative and auto-populate. Flag UNRESOLVED only for genuine ambiguity, illegibility, inter-sheet conflict, or confidence below threshold. Never silently overwrite in either direction. Overrides go through accept/override-with-reason.
- **UNRESOLVED is the review mechanism.** Do not invent a parallel review system. Low-confidence and conflict results go into the existing UNRESOLVED workflow.
- **Snapshots.** Never mutate inputs of a project whose report snapshot is finalized. Re-extraction on such a project produces a new numbered revision with a delta summary, using the existing revision mechanism.
- **Nationwide scope.** Judge every rule against any drawing set from any architect anywhere in the US, not only the current test project. No hardcoded room names, sheet-number patterns, scales, brands or project-specific values.
- **Root causes only.** No workarounds that mask the three bugs above. If the current tracing approach is structurally wrong, replace it.

## AUTONOMY

- Make your own decisions on defaults, thresholds, library choices and UI patterns. Record each decision and its reason in the final report.
- **Hard stop and ask only if:** a migration or cleanup would delete or rewrite extracted data on real (non-test) projects, or required data provably does not exist anywhere.
- Do not open a second terminal session. First confirm the working tree is clean and the last session's commits landed. If not, stop and report.

## STEP 0 — AUDIT BEFORE CHANGING ANYTHING

1. Map the current extraction pipeline: entry route or action, every function involved, the prompts sent to the vision API, the tables written, and where UNRESOLVED flags are created. Write this map to `docs/extraction-pipeline-audit.md`.
2. Identify the exact code path that causes each of the three bugs and name the file and function in the audit doc.
3. Determine whether uploaded PDFs carry vector content (check with `pdfjs-dist` operator lists on whatever drawing sets exist in `REFERENCE-DOCS/` and test fixtures). Record the result. The pipeline must support both vector and raster (scanned) sheets.
4. List existing tables and columns that already hold rooms, walls, openings and provenance. Reuse and extend them; do not duplicate.

## STEP 1 — SCHEMA MIGRATION

Extend the schema with what is missing from this list, adapting names to existing conventions. All new tables get RLS policies matching the existing org/project policies.

- **`drawing_sheets`:** project_id, file_id, page_index, sheet_number, sheet_title, revision, revision_date, discipline/classification (`floor_plan`, `elevation`, `section`, `window_schedule`, `door_schedule`, `mechanical`, `detail`, `spec`, `cover`, `other`), has_vector_content, classification_confidence.
- **`sheet_scale_calibrations`:** sheet_id, stated_scale_text, stated_ratio, scale_bar_ratio, dimension_check_ratio, dimension_check_source_bbox, agreed_ratio, max_disagreement_pct, status (`confirmed` | `unresolved`), confirmed_by, confirmed_at.
- **`wall_segments`:** sheet_id, centerline geometry (start/end in sheet units and feet), thickness_in, wall_type (`exterior` | `interior` | `unknown`), orientation_deg, compass_orientation (N/NE/E/…), detection_method, confidence, bbox.
- **`room_polygons`** (or extend the existing rooms table): sheet_id, polygon (ordered vertices in feet), gross_area_sqft (includes half-wall), net_area_sqft (inside face), perimeter_ft, exterior_wall_length_by_orientation (jsonb), label_text_exact, label_bbox, room_number_text, ceiling_height_ft plus its own provenance, volume_cuft, confidence.
- **`opening_detections`:** sheet_id, room_id, wall_segment_id, type (`window` | `door`), tag_text_exact, schedule_row_id, width_in, height_in, u_factor, shgc, confidence.
- **Provenance columns** on every field above that does not already have them: `source_sheet_id`, `source_bbox`, `extraction_method`, `confidence`, `extraction_run_id`, `extracted_at`.
- **`extraction_runs`:** project_id, started_at, finished_at, pipeline_version, sheet_ids, status, summary jsonb.
- **Org-level setting** `extraction_confidence_threshold`. Choose a sensible default (record your choice and reason).

Verify every new table and column through the Supabase REST API (select plus an RLS check as a non-owner org member) before writing application code.

## STEP 2 — IMPLEMENT THE PIPELINE (each stage gates the next)

### Stage 1 — Sheet index
Classify every page. Read the title block for sheet number, title, revision and date. Store everything exactly as drawn. Sheets classified with low confidence become UNRESOLVED and are not silently skipped.

### Stage 2 — Scale gate (hard gate)
For each floor-plan sheet, compute the scale three independent ways:
1. the stated scale text (e.g. `1/4" = 1'-0"`), including per-viewport scales when a sheet has more than one;
2. the graphic scale bar, if present;
3. at least one long dimension string (prefer an overall exterior dimension) compared with its drawn length.

If the available methods agree within a tolerance (choose the tolerance and justify it; around 1% is the target), the scale is confirmed. Otherwise create an UNRESOLVED scale item and **block stages 3–8 for that sheet**. "NTS" or a missing scale always means UNRESOLVED. Never assume a default scale.

### Stage 3 — Line classification
Classify every line on the sheet before any room logic runs:
- **wall** = a pair of parallel lines at a plausible wall thickness (choose the range and justify it; it must cover 2x4, 2x6 and masonry walls), or a filled or poched wall region;
- **dimension / extension line** = a single stroke with tick, arrow or dot terminators and associated dimension text, or a short perpendicular extension with a gap at the object;
- hatch, grid line, text leader, furniture/fixture, door swing arc, other.

Only walls move forward. For vector sheets, use geometry from the operator list. For raster sheets, use the vision API with a structured JSON schema, then validate its output geometrically. Never accept vision coordinates without a geometric sanity check (parallelism, thickness, closure).

### Stage 4 — Wall graph
Collapse each wall pair to a centerline. Join centerlines at corners, tees and crosses within a snap tolerance. Close door and cased openings across their jambs so rooms enclose. Classify walls as exterior or interior using the building footprint. Compute the compass orientation of each exterior wall using the confirmed north arrow. If there is no north arrow, raise an UNRESOLVED item that reuses the project's existing orientation confirmation; do not add a duplicate prompt.

### Stage 5 — Room polygons
Build enclosed faces from the wall graph (planar face extraction). For each room, compute gross area, net area, perimeter, and exterior wall length per compass orientation. Use the shoelace formula on vertices already converted to feet. Store true polygons. Bounding rectangles are forbidden.

### Stage 6 — Labels by containment
A room's name and number are the text items whose insertion point lies inside that room's polygon (point-in-polygon). Store `label_text_exact` exactly as drawn, with no normalization, renumbering or dedup suffixing. "Bedroom #2" stays "Bedroom #2".
- If a polygon contains zero labels, mark it UNRESOLVED.
- If a polygon contains two or more room-name labels, mark it UNRESOLVED as a possible merge. This is the tripwire for bug 3.
- If a label lies outside every polygon, mark it UNRESOLVED.

### Stage 7 — Openings and schedule reconciliation
Detect window and door symbols and their tags on the plans. Join each tag to its row in the window or door schedule for size, U-factor and SHGC. Reconcile:
- plan tag count vs. schedule quantity, per tag;
- tags shown on elevations vs. plans where elevations exist.

Every mismatch becomes an UNRESOLVED conflict that shows both values and both source sheets. Never pick one side silently.

### Stage 8 — Heights and volume
Take ceiling heights from sections, elevations or room tags, with provenance. If no sheet contains a height, raise a field-entry gap item. This is the legitimate manual-entry case under the drawing-authority rule. Volume = net area × height. Vaulted or sloped ceilings must be represented, not averaged silently.

### Stage 9 — Review integration
Everything with confidence below the org threshold, and every conflict from stages 2–8, appears in the existing UNRESOLVED UI with:
- the value;
- a crop of the source region (from bbox);
- the source sheet and revision;
- tap-to-accept, or override with a required reason.

The report gate stays as is: nothing reaches Manual J while any item is UNRESOLVED.

### Stage 10 — Revision handling
When a sheet is re-uploaded with a new revision, re-run stages 1–9 for that sheet only. For non-finalized projects, update values and log the change in the audit trail. For finalized projects, create a new numbered revision with a delta summary (rooms added or removed, area deltas, opening deltas). Never mutate the frozen snapshot.

## STEP 3 — TESTS (all must pass)

**Unit tests**
- Shoelace area, perimeter, point-in-polygon, and wall-pair detection.
- A dimension-line fixture that must NOT be classified as a wall.

**Regression tests, one per original bug**
- Label containment preserves "Bedroom #2" exactly.
- Two adjacent rooms separated by a wall with a dimension string drawn through both remain two polygons, never one.
- Room polygons for an L-shaped room are not rectangles, and the area matches the hand-computed value.

**Scale gate tests**
- Agreement within tolerance confirms the scale.
- Disagreement blocks the sheet.
- "NTS" blocks the sheet.

**Reconciliation test**
- A window schedule quantity that differs from the plan tag count produces UNRESOLVED and does not auto-resolve.

**Snapshot test**
- Re-extraction on a finalized project creates a revision and leaves snapshot values unchanged.

**Integration test**
- Run the full pipeline on every real drawing set in `REFERENCE-DOCS/` and test fixtures. Write per-room results (label, gross, net, exterior wall by orientation, confidence) to `docs/extraction-benchmark-results.md`. Where a hand takeoff or a Wrightsoft report exists for that house, compare conditioned floor area and list every room that differs by more than 2%, with the cause.

Then run `tsc --noEmit`, the full test suite, and a production build. All must be clean.

## STEP 4 — COMMITS (batched by logical unit, each after tests pass)

1. `audit: extraction pipeline map and bug root causes`
2. `db: takeoff pipeline v2 schema + RLS`
3. `extract: sheet index + scale gate`
4. `extract: line classification + wall graph + room polygons`
5. `extract: label containment + openings/schedule reconciliation + heights`
6. `review: UNRESOLVED integration + revision handling`
7. `test: regression, integration, benchmark results`

No commit may skip test verification.

## STEP 5 — REPORT BACK

Report the following:
- the root cause of each of the three bugs (file and function);
- every autonomous decision you made (thresholds, tolerances, libraries), each with its reason;
- the vector vs. raster findings for the reference sets;
- the benchmark table summary: rooms extracted, rooms UNRESOLVED and why, area deltas vs. any hand or Wrightsoft reference;
- anything that remains unresolved or out of scope, especially anything that touches Manual D or later build steps, which you must not have changed.
