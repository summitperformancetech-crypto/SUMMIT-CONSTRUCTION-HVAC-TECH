# SUMMIT-BUILD-SEQUENCE.md — canonical residential pipeline spec

**Status:** authoritative. `lib/pipeline.ts` is the executable form of this
document. They must not drift — every pipeline change updates both, in the
same commit.

## The rule

The residential project workflow is a **strict in-order guided stepper**.
There are fourteen ordered stages. A stage is `locked` unless **every prior
stage's exit gate is `true`**. Exactly one pure function —
`computePipelineState(input: PipelineInput): PipelineState` — decides stage
status. Every consumer reads from it and none computes its own readiness:

- the stepper navigation (`components/pipeline/PipelineStepper.tsx`)
- each stage component's disabled / "Next" state
- the project-header pipeline badge
- `GET /api/projects/[id]/pipeline-state`
- `POST /api/projects/[id]/finalize`
- `POST /api/reports` and `POST /api/reports/revise` (defense-in-depth)
- `lib/reportGate.ts` (`getReportGenerationGateStatus` is now a thin adapter
  over `computePipelineState(...).stages.finalize`)

## Automation model

**Full auto-propose + review.** The AI proposes everything it can. Each
proposal is one-click **Accept** or **Override-with-reason** (recorded in
the existing `field_resolutions` audit table via `lib/aiProposals.ts`). The
technician's only from-scratch inputs are:

1. address / name / type (at project creation)
2. **the one** building-orientation compass confirmation (stage 4, pre-filled from drawings)
3. resolving UNRESOLVED extraction flags (stage 6, after takeoff auto-population)
4. the licensed sign-off (stage 17, parallel)

Everything else is an Accept or an Override.

`computePipelineState(...).canFinalize` is `false` while
`outstandingProposals > 0`, regardless of the individual stage gates.

## The ordered stages

| # | Stage (`PipelineStage`) | Human action | AI / automatic | Exit gate (unlocks next) |
|---|---|---|---|---|
| 1 | `project` | Address, name, type at creation | — | Row exists; `project_type === 'residential'` |
| 2 | `climate` | Confirm once | Auto-resolve county + design temps from address | `climate_confirmed === true` **and** a `climate_zone_reference` row with `winter_design_temp_f`, `summer_design_temp_f`, and `summer_coincident_wetbulb_f` |
| 3 | `drawings` | Upload file(s) | Extraction runs automatically per file on upload (`app/api/drawings/extract/route.ts`); reads north arrow / site plan orientation; traces floor-plan rooms, exterior walls, openings, and floor stacking; auto-detects which page is the floor plan (`detectUnambiguousFloorPlanPage`) | Every drawing `extraction_status === 'completed'`. Which page renders as the floor-plan image is **not** required here - it doesn't gate takeoff data (every completed drawing is applied regardless, stage 5) - see stage 14 |
| 4 | `orientation` | **Confirm the front-facing compass direction — ONE TIME. Pre-filled from the drawings' north arrow and site plan when detected.** | Pre-fills from completed drawings' `orientation.description` (`suggestedFrontFacesFromDrawings`); human still clicks Confirm once | `building_front_faces` set **and** cardinal (N/E/S/W). Intercardinal is allowed only with a recorded acknowledgement (`field_resolutions` `projects/<id>/orientation_intercardinal_ack`) that per-room compass walls will be entered by hand. |
| 5 | `takeoff` | Review takeoff summary or click re-run if needed | On entry: auto-apply the traced takeoff from **every** completed drawing (`lib/extractionApply.ts`'s `orderDrawingsForApply` — rooms created with measured areas, outside walls, and floor stacking; blank envelope fields filled; orientation transform applied; local-exhaust drafts created) and auto-propose initial Zones (`proposeZoning`) | ≥1 conditioned room populated from takeoff and every conditioned room assigned an initial `zone_id` |
| 6 | `field_review` | Accept / Override only real UNRESOLVED exceptions (comes AFTER all data is extracted and auto-populated) | Cleanly traced rooms, exterior walls, and aligned floor stacking are already auto-filled; only genuine exceptions block. Per-room duct location / duct insulation are **not** Field Review items (the drawings never show ductwork) - they are one project-level question at stage 7. Duct insulation spec, minimum duct diameter and HVAC equipment location are **not** Field Review items either - they are design choices asked at stages 11 and 12 | `countUnresolvedFields(...) === 0` (per-room `duct_location` / `duct_insulation_r_value` are not counted) |
| 7 | `rooms_envelope` | Review the already-filled room set + envelope; edit; answer **"Where do the supply ducts run?"** (supply duct location + insulation R-value, one card at the top) and press **Confirm**; **Accept** | Re-applies any Field Review overrides automatically; human-entered values are never overwritten. The duct question is pre-filled from the attic type (vented/unconditioned attic → Attic-Unconditioned, R-8); every conditioned room inherits it, and a room's own duct fields (Edit) are an optional override. Garages, porches, attics and stairs get no ducts | ≥1 conditioned room; `checkDataCompleteness(rooms)` clean (every room has floor area; whole-house glazing non-zero); no unapplied measured areas/walls; `proposal:rooms` Accepted or Overridden; project supply duct setting confirmed (`projects.supply_duct_confirmed_at` set; a pre-fill alone does not count; an already-Finalized project is exempt) |
| 8 | `zones` | Review the already-filled AI zoning or edit it; **Accept** | Zones already populated at stage 5; re-run button available | Every conditioned room has a `zone_id`; `proposal:zoning` Accepted or Overridden |
| 9 | `manual_j` | Read-only (go back to fix inputs) | `computeManualJ` — always live; duct gains/losses use each room's effective duct location and R-value (room override if a person set one, otherwise the stage-7 project setting) | Non-null result; every zone-with-rooms has `coolingTotalBtuh > 0` |
| 10 | `duct_pins` | Confirm or drag each AI-placed pin; "Confirm all" available | `proposeRoomPins` / `proposeMechanicalPins` (`lib/pinPlacement.ts`) — one pin per conditioned room from `rooms.position_*` / extraction `room_position` centre; one AHU + return + condenser pin per zone (heuristic). **Does not import `lib/pdfRoomGeometry.ts`.** | Every conditioned room (with a zone + floor area) has a resolved pin; every zone-in-use has resolved AHU / return / condenser pins (position column set or `field_resolutions` row) |
| 11 | `manual_d` | Review; answer **"Duct insulation spec and minimum duct size"** (one card at the top) and press **Confirm**; Accept | Auto: derive ASP from selected equipment or documented defaults; auto-generate `duct_runs` from pins; propose diffusers, terminations, AHU install detail | Every conditioned room has a branch `duct_run`; per-zone branch CFM vs. selected equipment rated CFM within 15% (grouped by shared unit for `single_system_zoned`); `proposal:duct_design` Accepted or Overridden; duct insulation spec and minimum duct diameter confirmed (`projects.manual_d_design_confirmed_at` set; a pre-fill alone does not count; an already-Finalized project is exempt). The spec is pre-filled from a drawing note, otherwise from the stage-7 supply duct R-value; the minimum is pre-filled from a drawing note, otherwise blank (no minimum). Manual D sizing and the report's Duct Sizing Schedule apply a minimum only once confirmed |
| 12 | `equipment` | Answer **"Where is the HVAC equipment located?"** (one card at the top) and press **Confirm**; Accept the AI pick per zone, or choose a different unit with a reason | Per zone (or one combined panel for `single_system_zoned`): write `rankEquipment(...)[0]` as the selection with `zones.equipment_selection_source = 'ai_proposed'` | Every zone-with-rooms has a `selected_equipment_id` whose evaluation has make/model + interpolated capacity at this project's design conditions; `equipment_selection_source` is `human_confirmed` or `human_override` (never left `ai_proposed`); equipment location confirmed (`projects.hvac_equipment_location_confirmed_at` set; pre-filled from a drawing note, otherwise "Attic"; an already-Finalized project is exempt). The report's per-system Equipment Spec shows the location |
| 13 | `ventilation` | Confirm drafts | `proposeExhaustSources` (bath/kitchen IRC minimums); `proposeMakeupAir` if exhaust exceeds threshold; `proposeDehumidification` from Manual J latent load | No `exhaust_source` left `pending_review`; `proposal:ventilation` Accepted or Overridden (a project with genuinely no exhaust/makeup-air/dehumidification is allowed — the *review* is gated, not the existence) |
| 14 | `finalize` | Read the checklist; pick the floor-plan page if it's still ambiguous (rare — see stage 3); click **Finalize Project** | The checklist is `computePipelineState` rendered; Finalize runs the gate server-side and freezes v1 | Exactly one drawing has `floor_plan_page_number` set (`lib/pipeline.ts`'s `floorPlanPageBlockers`); `projects.finalized_at` set; `calculation_snapshots` v1 exists |

### Terminal / parallel (not part of the strict chain)

| # | Stage | Notes |
|---|---|---|
| 15 | Reports | Download internal / client / summit-standard; version history. All render from frozen `snapshot_data`. Disabled until `pipelineState.finalized`. |
| 16 | Revision | "Create New Revision" + reason → re-runs the full gate → freezes vN+1. |
| 17 | Sign-off | Licensed reviewer attests; attaches `report_sign_offs` to a specific frozen version; rendered on the PDF. |

## Hard invariants

1. **Every stage gates the next.** `stages[N]` is `locked` unless every
   prior exit gate is `true`; `available`/`in_progress` the instant the last
   prior gate flips.
2. **No dead ends.** Every non-terminal stage has a "Next" that unlocks the
   following stage. Terminals are Reports and Sign-off only.
3. **One orientation confirmation, human, once.** `grep -rn
   "building_front_faces" components/` shows exactly one component that
   *writes* it: `components/building-orientation-gate.tsx`. Everything else
   reads it.
4. **Sections communicate.** Every stage component calls `refreshPipeline()`
   after any successful write; `computePipelineState` re-runs on the fresh
   bundle; a blocker fixed in stage N flips stage N+1 with no page reload.
5. **Finalize is the only freeze path.** `grep -rn "calculation_snapshots"
   app/api/` shows inserts only in `finalize/route.ts` and
   `revise/route.ts`. `POST /api/reports` never inserts one — it returns
   `409` if the project is not finalized.
6. **Every AI proposal is Accepted or Overridden before Finalize.**
   `canFinalize` is `false` while `outstandingProposals > 0`.
7. **This document matches `lib/pipeline.ts` stage-for-stage.**

## Migration

`supabase/migrations/20260901000000_add_pipeline_finalization.sql`:

- `projects.finalized_at timestamptz` (nullable).
- `zones.equipment_selection_source text` (nullable; `ai_proposed` |
  `human_confirmed` | `human_override`).
- Backfill: any project with a `calculation_snapshots` row →
  `finalized_at = that snapshot's created_at`; any zone with a
  `selected_equipment_id` → `equipment_selection_source = 'human_confirmed'`
  (it was a human pick under the old UI). No destructive changes.
