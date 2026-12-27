# CLAUDE CODE PROMPT: Summit takeoff conditions, trade layers and reference graph (v2.2)

Paste everything below the line into Claude Code from the `summit-hvac` repo root. Run it only **after** the takeoff pipeline v2 task (`summit-takeoff-pipeline-claude-code-prompt.md`) has passed its tests and is committed. First add `takeoff-conditions-v2.2.ts` to the repo as `src/types/takeoff-conditions.ts`.

---

## ROLE

You are extending Summit's floor-plan extraction step with an estimating layer. The extraction schema (`src/types/takeoff.ts`, v2.1) does not change. `src/types/takeoff-conditions.ts` (v2.2) sits on top of it. Use its types and functions as written.

This is part of the extraction step. Do not touch Manual D, Manual S, the equipment catalog, report layout or any later build step. Confirm the working tree is clean and use one terminal session.

## RULES THAT DO NOT BEND

- Conditions group and total measurements. They never change one.
- Assembly defaults (stud spacing, waste, height, cost) live in versioned assembly records, never in extraction output. A plan note always beats a default.
- A default height is a **proposal**. It is saved as UNRESOLVED and cannot reach Manual J until a tech accepts it. The report gate stays as it is.
- Finalized projects are never edited. A reassignment there needs a new revision.
- `unit_cost` stays null in Summit HVAC, with no cost field in the UI. It is for Summit Precon.
- Nationwide scope: no hardcoded sheet numbers, room names, layer names or spacing.

## STEP 1: READ CAD LAYERS FIRST

Many PDFs keep the drafter's CAD layers as optional content groups. Read them before geometry or vision.

1. For each page, map every path to its layer through the page's `/Properties` and the `BDC /OC` markers. Strip external-reference prefixes (text before `|`).
2. Save `source_layer` on every extracted line and symbol. Classify by layer name plus geometry, and let geometry overrule a misleading name.
3. If a page has no layers, use the existing v2 method. Never require layers.

## STEP 2: SCHEMA

Migrate, with RLS matching existing project policies: `assemblies`, `conditions`, `takeoff_items`, `condition_reassignments` (append-only), `sheet_references`, `typical_groups`. Verify each through the REST API as an owner, and as a user from another org, who must see nothing.

`takeoff_items.origin` is `AI_EXTRACTED`, `USER_CREATED` or `USER_EDITED`. Editing an AI item keeps the original value in the existing override record.

## STEP 3: BEHAVIOR

**Conditions.** Create default conditions from extraction results. Reassign is one action from the item: call `reassignCondition`, write the audit row in the same transaction, and offer undo. Types must match, so an area cannot move to a linear condition. Say why in the UI.

**Trade layers.** Toggles for Walls & Framing, Rooms & Flooring, Doors & Windows, Plumbing & Fixtures, Electrical & HVAC, and Concrete, plus Roofing, Exterior Cladding and Insulation. Hiding a layer never changes totals. AI items and user items must look different without relying on color alone. Show an "Unassigned" count so nothing disappears.

**Heights.** Use `resolveRoomHeight` and `wallHeights`.
- Order: user decision, then room label, then section or elevation, then default.
- Sheets that disagree by more than half an inch are UNRESOLVED and show both values and both sheets.
- A shared wall keeps a height for each face and is framed to the taller side.
- Offer one bulk accept for all rooms using the default, listing each room. Log it per room.
- Stairs and rooms open to above are flagged, not given a default.
- Sloped and vaulted ceilings keep their real shape (low height, high height, and where the slope runs). Never average them into one height without a logged user decision.

**Reference graph.** Extract detail callouts, interior elevation markers, section cuts, wall-type tags, window tags and door tags.
- Store text exactly as drawn. Link it to a view on a sheet or to a schedule row.
- Resolve targets from title blocks, never from the cover index.
- The same text can mean different things by symbol shape and layer (door 2, view 2). Decide by context, and mark it AMBIGUOUS when context does not settle it.
- Clicking a reference opens the target view. Clicking back returns to the same spot.
- Any status except LINKED raises UNRESOLVED.

**Typical groups.** The multiplier applies only in totals (`totalCondition`), never to stored measurements. A user confirms every group; AI may only suggest one. An item belongs to one group at most. **Never multiply Manual J loads:** identical rooms on different faces or floors have different loads, so each needs its own calculation.

## STEP 4: TWO CHECKS FROM THE SCHNEIDER TAKEOFF

1. **What is above and below.** Register floors to each other using shared walls and stacked openings, then overlay the room polygons to set `above_ceiling` and `below_floor`. Never infer it from joists. On Schneider, joists over the garage were misread as living space above; it is unfinished attic.
2. **Symbol counts.** Count symbols by geometry, then compare with text labels. A mismatch raises UNRESOLVED. "None found" is only allowed when every symbol in the legend has been searched for.

## STEP 5: TESTS

Unit: everything in `takeoff-conditions.ts`, including type mismatch, finalized project, disagreeing heights, default stays UNRESOLVED, multiplier totals, and unresolved items left out of totals.

Schneider set (`lib/__tests__/local-fixtures/schneider-22-13-construction-set.pdf`). These are AI counts, **not a verified golden set**. If you get a different number, find out which is right; do not tune to match.

| Check | AI count |
| --- | --- |
| Callouts to A2.1 from A2.0 | 65 |
| Callouts to A8.0 from A3.0 / A3.1 | 18 / 2 |
| Joists on A6.0 / A6.1 | 232 / 95 |
| Standard outlets on A9.0 / A9.1 | 44 / 16 |
| Switches on A9.0 / A9.1 | 44 / 21 |
| Recessed fixtures on A9.0 / A9.1 | 39 / 10 |
| Living room height | User decision 10'-0"; without it, UNRESOLVED (A3.0 and A8.0 say 12', A6.0 says 10') |
| Conditioned area above the garage | 0 |
| Window D | UNRESOLVED (tagged on two floors, scheduled once) |

Regression: all v2 pipeline tests still pass. A PDF with no layers still extracts.

Then run `tsc --noEmit`, the full test suite and a production build. All must be clean.

## STEP 6: COMMITS

1. `extract: read CAD layers`
2. `db: conditions, references, typical groups + RLS`
3. `takeoff: conditions, reassign, heights`
4. `extract: reference graph + floor overlay + symbol counts`
5. `ui: trade layers, reassign, reference links`
6. `test: conditions and Schneider checks`

## STEP 7: REPORT

List decisions and reasons, counts that differ from the table and which is right, and anything unresolved. **Stop and ask only if** a migration would delete or rewrite real project data.
