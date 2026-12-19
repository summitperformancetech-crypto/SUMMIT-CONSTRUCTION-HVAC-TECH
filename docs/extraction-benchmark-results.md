# Takeoff Pipeline v2 — Benchmark Results

Real-world validation of Stages 1–8 against an actual production drawing
set, run outside the normal save path (read-only against Supabase
Storage/DB — **no writes**, no mutation of the real project). This
supplements `docs/extraction-pipeline-audit.md` (the pre-build audit)
with post-build, real-data evidence.

## Test subject

- Drawing: `22-13 schneider construction set 10-18-22.pdf`, project
  "Schneider Project Test 1" (a real, live Supabase project — read-only
  access via service-role key, downloaded once per run, never modified).
- 16 pages, every page a real vector PDF (CAD-exported), not a scanned
  raster — see **Vector vs. raster** below.
- Two floor-plan sheets: page 6 ("A3.0", 1st floor) and page 7 ("A3.1",
  2nd floor).
- `lib/pdfRoomGeometry.ts`'s own file-header comment already publishes a
  prior result on this exact sheet: **17/18 rooms correctly named** via
  its standalone wall/polygon primitives. This benchmark re-validates
  that claim through the full, newly-built Stage 1–6 pipeline (sheet
  classification → scale gate → geometry → label OCR), not just the
  primitives in isolation.

No local `REFERENCE-DOCS/` file is a real drawing set — only completed
reports (`4308 Vivian Street.pdf`, `MJS - 4308 Vivian Street.pdf`) and
spec/vision documents. Every real drawing set available for this
benchmark lives in production Supabase Storage.

## Stage 1 — sheet index & classification

All 16 pages classified with a sheet number, title, category, and
confidence from the existing whole-document extraction prompt (extended,
not duplicated into a second per-page call — a deliberate cost/latency
decision, see the final report). Representative results:

| Page | Sheet # | Classification | Confidence | Stated scale |
|---|---|---|---|---|
| 1 | CS | cover | 1.00 | — |
| 6 | A3.0 | floor_plan | 1.00 | 1/4" = 1'-0" |
| 7 | A3.1 | floor_plan | 1.00 | 1/4" = 1'-0" |
| 8 | A4.0 | elevation | 0.93–0.95 | 1/4" = 1'-0" |
| 15 | A9.0 | mechanical | 0.70 | 1/4" = 1'-0" |
| 16 | A9.1 | mechanical | 0.70 | 1/4" = 1'-0" |

Both floor-plan sheets classified correctly at full confidence across
every run. The two mechanical sheets consistently landed at 0.70,
below the org's default 0.75 `extraction_confidence_threshold` — these
correctly surface in `unresolved_items` every run
(`sheet:A9.0 - classified as "mechanical" at 0.70 confidence, below the
0.75 threshold`), exactly as Stage 9 is supposed to behave.

One real, bounded finding: a few non-floor-plan sheets' classification
label/confidence drifted slightly between repeated runs of the same PDF
(e.g. page 14 "A8.0" read as `elevation` (0.93) in one run and `other`
(0.88) in another; page 4 "A2.1" as `detail` at 0.95 vs. 0.97). This is
ordinary LLM non-determinism in the underlying whole-document vision
call, not a pipeline defect — it never affected either floor-plan
sheet's classification or scale text across any run.

## Stage 1 — vector content check

All 16 pages: **VECTOR**, 9,942–45,410 real line/curve segments per page
via `parsePageSegments`. Consistent across every run. See **Vector vs.
raster** below.

## Stage 2 — scale gate

Both floor-plan sheets stayed `status: unresolved` in **every** run —
correctly. Method 1 (stated scale text, "1/4\" = 1'-0\"") always reads
cleanly. Methods 2/3 never produced a trustworthy independent
confirmation on this real sheet:

- Page 6, Method 2 (scale-bar tick detection): OCR of the detected
  candidate region returned `"6\n\n2'-6\"\n\n5'-10\""` — not a coherent
  scale-bar reading.
- Page 6, Method 3 (dimension check): OCR returned `"553 S.F."` /
  `"688 S.F., AT"` on different runs — a **room-area callout**, not a
  real building dimension. The candidate-detection heuristic
  (`detectDimensionCheckCandidate`) is picking up plausible-looking but
  wrong text.
- Page 7: no scale-bar candidate detected at all in one run; Method 3
  OCR'd an empty string in another.

This is a genuine, unresolved gap, not a bug masked by a workaround:
the ≥2-independent-method gate (`computeScaleGate`,
`SCALE_AGREEMENT_TOLERANCE_PCT = 1`) did exactly what it's designed to
do — it refused to trust Method 1 alone and correctly left both sheets
`unresolved`, blocking Stage 3+ in the real (non-benchmark) pipeline.
**On this real sheet, as built today, neither floor plan would clear
Stage 2 without a human confirming scale.** Improving Methods 2/3's
candidate-detection heuristics to reliably find a real scale bar or a
real long dimension on a cluttered real sheet is scoped out of this
session (see final report, "left unresolved").

The benchmark harness (not the real pipeline) used a one-line override
to fall back to the stated-scale-text ratio alone specifically so
Stages 3–6 could still be exercised and reported on here. This override
exists only in the throwaway benchmark script, which has been deleted;
it was never part of the shipped pipeline.

## Stages 3–6 — room geometry: before vs. after the crop-padding fix

### The defect

The first real-data run surfaced badly garbled "room names" — e.g. a
single discovered region's OCR'd label came back as:

```
6'
1'-10"
16'-0"
HALLWAY
10'-0" CLG.
4'-0"
5'-9"
8
```

with correspondingly wrong areas (an actual room reading as 5.6 sqft).
First hypothesis — `findTextRuns`'s unfiltered glyph clustering merging
differently-sized text — was implemented (a median-height post-filter
on label candidates) and **disproven** by a second real-API run: the
exact same garbling persisted. Diagnostic detail and the real root
cause (a fixed 0.02-page-fraction OCR crop pad, not the clustering) are
in the `fix(roomGeometryPipeline)` commit message and the file's own
comment at `cropBoxForRun`.

### Before (fixed-padding, page 6, same discovered region each time)

```
"ROOM
' CLG.
SIDE PORCH
10'-0" CLG.
1": net=23.8 sqft, confidence=0.9, sourceLabelCount=1, vertices=7
```

### After (proportional padding, same region, same net area)

```
"SIDE PORCH
10'-0" CLG.": net=23.8 sqft, confidence=0.9, sourceLabelCount=1, vertices=7
```

Identical polygon (net area unchanged — same geometry, same
confidence) with a clean label instead of a 5-line blob. This pattern
repeated across the sheet. Other clean post-fix reads on the same real
page: `"LIVING ROOM\n12'-0" CLG."`, `"UNFINISHED ATTIC\n9'-0" CLG."`,
`"2-CAR GARAGE\n10'-5½" CLG."`, `"MASTER CLOSET\n..."`. Multi-label
("compound open-plan") regions still sometimes pick up a trailing
sheet-detail tag (`13/A8.0`) or an adjacent dimension string on the
*second or third* label in a split group — visibly far less severe than
the pre-fix blobs, and these compound splits are already routed to
`unresolved_items` as "possible merge — confirm the split is correct"
per Stage 6's own design, not silently accepted.

### A separate, pre-existing gap: over-segmentation

Room *counts* did not improve with the label fix, and are not what it
targeted: page 6 discovered 74 regions before the fix and 92 after
(page 7: 6 before, 15 after) against a real room count of roughly
18–19 on page 6 and 5–6 on page 7 (per the vision extraction's own
24-room total split across both floors). The flood-fill region
discovery (`buildBarrierGrid`/`discoverRooms`, tuned originally against
a clean synthetic fixture) over-segments a dense real sheet into many
small sliver regions — door swings, closet-within-closet corners,
porch-corner leftovers — each of which, once OCR crops got more
precise, now more often successfully reads *some* nearby text (a stray
dimension, a sheet-detail tag) instead of returning empty. That is why
the after-fix room count went *up*, not down: more slivers got a
non-empty (if often meaningless) label instead of silently failing OCR.

This is a real, separate, bounded limitation — not something this
session's fix introduced or was scoped to solve — and it is already
correctly gated: every compound/split region is flagged
`unresolved_items` as a possible merge needing human confirmation, per
the existing Stage 6 design. Tuning the flood-fill's own area/seed
thresholds against real dense sheets (vs. only the synthetic two-room
fixture) is explicitly left for a follow-up.

## Comparison to `pdfRoomGeometry.ts`'s own prior 17/18 result

The prior claim was for the wall/polygon primitives run standalone. The
full Stage 1–6 pipeline reproduces that same underlying wall geometry
faithfully (confirmed via wall-segment counts and the correct
interior/exterior classification in the synthetic regression suite),
and — after this fix — now also reads clean, correct names for the
large majority of real, correctly-sized single-label rooms on this same
sheet. It does **not** yet match 17/18 at the room-*count* level,
because of the over-segmentation gap above: the full pipeline reports
far more discovered regions than real rooms, several of which carry a
spurious non-room label. Read at the level of "does a correctly
discovered single-room region get a correct name," the fix closes the
gap the prior claim was about. Read at "does the pipeline report
exactly the right number of rooms with exactly the right names and
nothing else," it does not yet, and that is accurately reflected in
`unresolved_items` rather than hidden.

## Vector vs. raster

Every page of this real drawing set is vector content (9,942–45,410
segments/page via `parsePageSegments`), consistently across every run.
No raster/scanned-image fallback path was exercised by this benchmark,
because this drawing set never required one. `lib/drawingExtraction.ts`'s
raster path remains untested against a real scanned sheet — flagged as
out of scope for this session, not claimed as validated.

## Stage 7 (reconciliation) / Stage 8 (volumes)

Not separately re-benchmarked against this sheet in this pass (no
window/door schedule tables were present on the floor-plan sheets
themselves to reconcile against); these stages have their own unit and
regression coverage in `lib/__tests__/drawingExtraction.test.mts`. The
`window_schedule`/`door_schedule` surfaced correctly as needing manual
verification in `unresolved_items` for this real extraction
(`window_schedule: 14-15 entries need verification against the source
drawing`), consistent across runs.
