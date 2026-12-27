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

### A second, separate real-sheet defect: over-segmentation (found and fixed)

Room *counts* did not improve with the label fix above, and were not
what it targeted: page 6 reported 92 "rooms" even after labels read
cleanly, against a real count of roughly 18 (per the vision
extraction's own room list for the 1st floor). The first hypothesis —
written in this doc's earlier revision — guessed this was the
flood-fill itself over-segmenting the sheet into many small sliver
regions. That guess was wrong. A direct geometry-only diagnostic (no
OCR, zero added cost) against the real page found:

- `discoverRooms`'s flood fill produces exactly **27 raw regions** on
  this sheet — already close to the real ~18, not "many slivers."
- A connectivity check on the wall-pair graph found 224 of 225
  centerline runs in one connected network (the real building), only 1
  isolated — ruling out furniture/casework being misclassified as
  walls, the second hypothesis considered.
- The real cause: `region.labelRuns` (`pdfRoomGeometry.ts`) attaches
  **every** nearby text run as a label candidate with no filtering, so
  one region sitting near several dimension strings, ceiling-height
  callouts, and sheet-detail tags ("6A/A8.0") was treated as having
  that many candidate room names and split into that many sub-rooms.
  27 real regions, several with 5–12 "labels" each, inflate to 92.

**First fix attempt (REMOVED — caused a worse bug, found from a real
published view of the data, not a benchmark number):**
`filterRegionLabelRuns`, a **per-region relative geometric** filter —
within one region, keep only label candidates within 85% of that
region's own largest candidate, scored by `width × segCount`. Measured
at the time as reducing 92 → 25 final rooms. That number looked like
success but wasn't: this scores by raw text *length*, which
systematically favors a long room name over a legitimately real but
*shorter* one sharing the same open region. On this sheet it silently
discarded "KITCHEN" and "BACK PORCH" labels next to a longer "MASTER
BEDROOM"/"DINING ROOM" label, before OCR ever ran — reporting
"Master Bedroom" at 478 sqft (true size ~300) and "Dining Room" at 291
sqft (true size ~160), with Kitchen and Back Porch missing entirely.
**No pre-OCR geometric proxy can reliably tell "a short real room name"
from "a dimension string" apart — both are short.** This was found by
the user directly inspecting a published visualization of the room
polygons, not caught by the benchmark's own summary numbers, which is
itself a finding: a count going down is not proof of correctness.

**Second fix attempt (also incomplete):** filter *after* OCR instead of
before — on real text content, not a pre-OCR geometric guess. OCR every
raw candidate in a region; drop results matching a sheet-detail tag
pattern ("6A/A8.0") or containing no letters at all. This fixed the
merge (0 rooms over 350 sqft at high confidence afterward — verified,
not assumed) but was still too permissive: a real end-to-end run then
reported single-letter grid/compass references ("N", "A", "D", "E",
"F") as their own "room names" (each contains *a* letter), a bare
ceiling-height callout ("10'-0" CLG.") as an extra room on its own (the
3-letter "CLG" technically satisfied "contains a letter"), and the same
physical room counted 2-4× over ("2-CAR GARAGE" four times) because
multiple nearby raw candidates independently OCR'd the identical
printed text and nothing deduplicated them.

**Current fix:** `looksLikeRealRoomName` now requires an actual
alphabetic word of 3+ letters that isn't itself one of a small, fixed
set of universal AIA/construction-drafting abbreviations (CLG, C.O.,
FP, DRY, REF, DW, etc. — a closed, standard vocabulary that exists on
any US residential sheet, not project-specific data), and
`dedupeByText` collapses candidates whose OCR'd text is identical
(normalized) before deciding a region's label count. Verified end to
end with real OCR: 0 rooms over 350 sqft at high confidence (the
merge bug stays fixed), no more single-letter/bare-abbreviation "rooms"
in the result, no more 3-4× duplicate entries for one physical room,
62 → 29 final rooms on this same sheet.

**What is still honestly unresolved, not glossed over:** on the same
real sheet, the densest sub-areas — the open-concept kitchen/living/
dining zone and the master-suite cluster — do not reliably resolve to
their real names run to run. One real end-to-end run read "Master
Bedroom," "Living Room," and "Kitchen" cleanly; a later run on the
identical fixed code read garbled fragments for the same areas instead
and routed them to `unresolved_items` as "needs a human name." This
reflects real OCR/text-clustering non-determinism on crowded regions
with many closely-packed text runs (10-21 raw candidates in the worst
observed cases), not a code regression introduced by either fix above
— and it is the pipeline behaving as designed when it genuinely cannot
read something (flag for a human, never guess), not a crash or a wrong
answer. Improving reliability specifically on crowded regions (likely
requiring work in `findTextRuns`'s glyph-clustering, not this stage) is
real, separate, not-yet-done work.

## Comparison to `pdfRoomGeometry.ts`'s own prior 17/18 result

The prior claim was for the wall/polygon primitives run standalone and
is **not yet matched** by the full Stage 1-6 pipeline, honestly: a real
run after the current fix read 29 named rooms against a real count of
roughly 18, with several of the sheet's biggest, most important rooms
(Master Bedroom, Kitchen, Living Room, Dining Room, Back Porch) failing
to resolve to a clean name on that particular run and landing in
`unresolved_items` instead. Other runs on the same fixed code have read
those same rooms cleanly. The gap to 17/18 is real and not fully
closed — this doc reports the actual run-to-run state rather than the
single best run, since a reader relying on this number for anything
should see the real variance, not a cherry-picked success.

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
