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

### Sliver-folding, and a better benchmark: the sheet's own printed totals

Individual room-count/name spot-checks turned out to be a weak signal —
run-to-run OCR variance on real vision-model calls means two runs of
the *identical* fixed code can read noticeably different numbers of
rooms cleanly. A much better, authoritative signal exists already: this
sheet prints its own official area totals in the title block
(`A/C: 2,350 S.F.`, `PORCHES: 564 S.F.`, `GARAGE: 553 S.F.`). Summing
every resolved room's `gross_area_sqft` by zone (porch/garage/other)
and comparing against these printed totals is now the primary benchmark
for this sheet, not individual room counts.

Also added: `foldTinySlivers` (`lib/roomGeometryPipeline.ts`) - a
Voronoi split of a genuinely compound region could produce a cell so
small it's an artifact of the split, not a real room (0-5 sqft
fragments cluttering earlier runs' output). Below a real 15 sqft
threshold, a sub-room's area now folds into its largest sibling from
the same split instead of being listed on its own, unless its name
itself says it's supposed to be small (closet, WC, linen, nook,
pantry). 5 unit tests, verified no regression.

### The retry fix, an infrastructure bug it exposed, and an honest read on whether it helps

A geometry-only diagnostic (free, no OCR) proved the sheet's biggest
open-concept region (3.5% of the page) has 21 different nearby text
candidates, and separately that several real rooms simply failed every
candidate's OCR read on a given run while the identical polygon read
fine on other runs - real model non-determinism, not a geometry bug.
Added one retry pass: if every candidate in a region fails to OCR to a
real name, try all of them once more before giving up.

Verifying that fix against the real sheet surfaced two further real
bugs, found in order:

1. **Infrastructure ceiling.** The retry roughly doubles the sheet's
   worst-case OCR call volume (up to ~40 extra calls for the two
   21/17-candidate regions alone). The existing
   `renderPdfPageCropToPngDataUri` launched a brand new headless
   Chromium instance, wrote a fresh temp PDF copy, and re-navigated +
   re-waited 1200ms on **every single call** - at this volume it
   reliably crashed Puppeteer's CDP connection or timed out a 10-minute
   run (3 consecutive real failures). Fixed in `lib/floorPlanRender.ts`
   (`openPdfPageCropRenderer`): open one browser + one already-rendered
   page per sheet, then screenshot a different clip region per crop -
   no relaunch, no re-navigation, no re-wait.
2. **A real concurrency bug the fix above introduced.** Stage 3-6 OCRs
   several label candidates in one region concurrently
   (`Promise.all`). The one-browser-per-crop version was accidentally
   safe under that concurrency, since every call got its own isolated
   page. Reusing one page for real reintroduced a race: Chrome
   DevTools Protocol's `Page.captureScreenshot` is not safe to call
   many-at-once on one session, and concurrent calls returned wrong/
   corrupted crops for many regions at once - **worse than no fix at
   all**, confirmed against the official totals below (Garage dropped
   from a clean 99% match to 0%, not just "didn't improve"). Fixed by
   queuing every `renderCrop` call onto a single promise chain so only
   one `page.screenshot()` is ever in flight.

**Real, measured results against the sheet's official totals, same
sheet, each a real end-to-end run:**

| Run | A/C (official 2,350) | Porches (official 564) | Garage (official 553) |
|---|---|---|---|
| Before retry fix | 1,078.7 sqft (46%) | 29.1 sqft (5%) | 544.8 sqft (**99%**) |
| Retry + renderer fix, concurrency bug present | 683.4 sqft (29%) | 0.0 sqft (0%) | 0.0 sqft (**0%**) |
| Retry + renderer fix + concurrency fix | 630.3 sqft (27%) | 29.1 sqft (5%) | 264.5 sqft (**48%**, one of two garage sub-regions resolved cleanly this run) |

The concurrency bug's signature (Garage, previously the single most
reliable region on the sheet, going to a flat 0%) is unambiguous and is
now fixed and verified - Garage reads cleanly again. **What this table
does not show is a clear win for the retry itself**: A/C and Porches in
the final row are not better than the pre-retry baseline, and the same
large, crowded regions (10-21 candidates) that failed on the first OCR
pass also failed on the retry's second pass in this run. That pattern -
the *same* candidates failing twice, not different ones succeeding on
the second try - suggests these specific crops are hard to read
regardless of attempt count (likely a label-isolation/crop-quality
issue in dense areas, not pure model stochasticity a retry can
overcome), not that the retry is actively harmful. The retry fix is
being kept (it is cheap, unit-tested, and logically sound for the case
it targets - a genuinely unlucky single OCR call on an otherwise clean
crop), but its real-world benefit on this sheet's hardest regions is
**not demonstrated** by this data, and is reported as such rather than
claimed. Reliably reading these crowded regions is real, separate,
not-yet-done work - likely requiring better per-candidate crop
isolation in `findTextRuns`/`discoverRooms` for dense areas, not
another retry.

## Comparison to `pdfRoomGeometry.ts`'s own prior 17/18 result

The prior claim was for the wall/polygon primitives run standalone and
is **not yet matched** by the full Stage 1-6 pipeline, honestly: across
the real runs in this document, several of the sheet's biggest, most
important rooms (Master Bedroom, Kitchen, Living Room, Dining Room,
Back Porch) have each failed to resolve to a clean name on at least one
real run and landed in `unresolved_items` instead, though other runs on
the same code have read those same rooms cleanly. The gap to 17/18 is
real and not fully closed — this doc reports the actual run-to-run
state and the official-total reconciliation (27-46% of A/C depending on
the run) rather than a single best run, since a reader relying on this
number for anything should see the real variance, not a cherry-picked
success.

**This comparison is now superseded by the 2026-12-27 FIX-ROOM-TAKEOFF
section below.** That prior "17/18 rooms" claim was itself only ever a
names-only check (see the corrected comment at the top of
`lib/pdfRoomGeometry.ts`) - nobody had compared a single polygon's AREA
against hand-measured ground truth until that workstream did. When they
did, `pdfRoomGeometry.ts`'s own wall detection (parallel stroke pairs)
turned out to be the wrong model for this real sheet, which draws walls
as solid gray fill - not a names/OCR-reliability problem at all, a
geometry one. The replacement (`lib/rasterRoomGeometry.ts`) is now the
primary path in production and passes a real per-room AREA check
against hand-measured golden data on both of this set's floor-plan
sheets.

## 2026-12-27 — FIX-ROOM-TAKEOFF: raster fill-tone pipeline replaces vector line-pair detection

Triggered by a real, specific, falsifiable complaint: 2 aggregate
"rooms" from the vector pipeline undercounted this sheet's real heating
load by 37% against a completed, real Manual J calc for a comparable
project (Vivian Street - see memory). Root cause, confirmed by
rendering the real sheet to a 96dpi raster and histogramming gray
values: **walls on this sheet are solid gray fill at one consistent
tone, not a pair of parallel strokes** - `pdfRoomGeometry.ts`'s whole
wall-detection model was architecturally wrong for this sheet, not
merely imprecise.

### What was rebuilt, in order

1. **Scale gate** (`lib/scaleGate.ts`): Method 3 (the dimension check)
   rewritten from "trust the single longest labelled run" to finding
   every tick-validated dimension line on the sheet (a real diagonal
   tick mark confirmed at each end, not just a nearby label) and
   requiring >=3 of >=8 real candidates to mutually agree within 1%,
   with at least one from each axis. A misread digit on one label can
   no longer single-handedly set the sheet's scale.
2. **Walls from fill** (`lib/rasterRoomGeometry.ts`): `findWallTone`
   finds the wall tone from the page's own gray histogram (confirmed
   tone 163 on A3.0's render, 164 on A3.1's - not hardcoded, and not
   the same value twice by coincidence either).
3. **Opening closure from real evidence**: `closeOpenings` ports the
   user-supplied Python reference tracer's logic (dashed header, glass/
   door lines, a 45-degree door-leaf swing ray-scan) - never a blanket
   "close any gap under X". Two real bugs were found and fixed here
   during this port, both confirmed against golden data before and
   after: (a) the glass/header line evidence reduced along the wrong
   axis, so real evidence was almost never recognized; (b) the
   transposed (vertical-wall) axis's free-end bounding-box lookup used
   the original image width as its stride with swapped operands,
   scrambling every vertical run's bounds - the entire vertical-opening
   pass had been finding zero candidates from the start. Fixing both
   took the result from one 12,308 sqft region (most of the house
   flood-filled into one blob) to matching golden on both sheets.
4. **Region -> polygon** (`traceRegionPolygon`/`simplifyPolygon`/
   `snapRightAngles`): grid-corner boundary tracing, closed-loop
   Douglas-Peucker to <=0.05ft, then axis snapping. Verified on both
   real sheets: every named room's simplified polygon area matches its
   raw pixel-count area within 1% (mostly exact).
5. **Names** (`lib/rasterRoomLabeling.ts`): reuses the vector
   pipeline's proven text classification
   (`looksLikeRealRoomName`/`dedupeByText`/the bounded OCR retry) but
   handles a region with >=2 real names differently on purpose: kept as
   ONE region with the combined area and both names listed, never split
   by nearest label (per golden-rooms.json's own hand-measurement note
   for this sheet's Kitchen+Dining space). A real multi-line OCR defect
   was found and fixed here too: a single crop can read back several
   unrelated lines at once (a sheet-detail tag, a dimension, the real
   name, and a ceiling-height callout, confirmed verbatim:
   `"7/AB0\n6'-0\"\nLIVING ROOM\n12'-0\" CLG."`) - `extractRoomNameLine`
   isolates just the real name line(s) instead of keeping the raw blob.
6. **Per-sheet confidence** (`lib/sheetTotalCheck.ts`): replaces a flat
   0.9 confidence constant with a real gate against the sheet's own
   printed area-breakdown caption (`"1ST FLOOR PLAN (A/C: 2,350 S.F.,
   PORCHES: 564 S.F., GARAGE: 553 S.F.)"` on A3.0, parsed and confirmed
   via real OCR on both sheets). A room reaches "confirmed" confidence
   only when it has exactly one name AND the sheet's summed conditioned
   area is within 1% of the printed total - never by adjusting the
   measured geometry to match.

### Real-sheet results (both floor-plan sheets in this set)

A3.0 (1st floor) - every room within 5% of golden, most within ~1%,
Kitchen+Dining correctly kept as the one documented open-plan merge,
house+garage at 2,902 sf vs. the sheet's own printed 2,903 sf (-0.05%):

| Room | Expected (sf) | Actual (sf) | Diff |
|---|---|---|---|
| 2-Car Garage | 530.7 | 531.2 | +0.1% |
| Living Room | 369.8 | 379.7 | +2.7% |
| Kitchen + Dining Room | 348.8 | 349.2 | +0.1% |
| Master Bedroom | 225.5 | 226.0 | +0.2% |
| Hallway | 192.9 | 194.1 | +0.6% |
| Master Bathroom | 153.2 | 153.8 | +0.4% |
| Master Closet | 134.9 | 135.4 | +0.4% |
| Bedroom #2 | 131.5 | 131.5 | -0.0% |
| Study | 102.4 | 102.9 | +0.5% |
| Foyer | 99.5 | 99.6 | +0.1% |
| Stairs | 91.9 | 92.6 | +0.8% |
| Utility Room | 82.9 | 83.7 | +1.0% |
| Bathroom #2 | 65.3 | 65.9 | +1.0% |
| Pantry | 57.9 | 58.4 | +0.9% |
| Mud Room | 43.8 | 44.1 | +0.7% |
| Master Toilet Room | 17.2 | 17.4 | +1.5% |
| Hall Closet | 14.0 | 14.7 | +4.7% |
| Bedroom #2 Closet | 11.3 | 11.4 | +0.6% |

A3.1 (2nd floor, golden data supplied partway through this workstream -
step 9's original "report page 7 as unverified" became unnecessary):
every room within 1%, Upstairs Hall+Stairs correctly kept as one open
region (189.3 sf vs. golden's 189.5), Unfinished Attic traced as its
own region matching golden exactly (240.4 sf both ways).

A full overlay image (every traced region, distinctly colored, with its
simplified polygon outlined) and this same table were generated for
John to review before this branch merges - saved outside the repo
(`~/Downloads`), never published anywhere, same as every other real
client drawing artifact from this session (see the git-history scrub
earlier in this doc's own history and `.gitignore`).

### Verified by

- `lib/__tests__/rasterRoomGeometry.realSheet.test.mts` - the real-data
  acceptance test above, both sheets, git-ignored local fixtures
  (skips with a clear message when absent - never committed, per this
  being a real client's drawing).
- `lib/__tests__/rasterRoomGeometry.synthetic.test.mts` - a synthetic-
  plan acceptance suite independent of any real drawing (both door
  axes, a 16ft dashed opening, an 18ft garage door, a 12sf closet,
  stair treads, a dimension line crossing an open room, rotation/
  mirror invariance within 0.5%, a plan 10% off its printed total
  producing zero confirmed rooms).
- `lib/__tests__/scaleGate.test.mts`, `rasterRoomLabeling.test.mts`,
  `sheetTotalCheck.test.mts` - unit coverage for each new module.

### Known gaps, not silently papered over

- **Porches are not traced at all yet.** Every porch on this sheet has
  an open (no-wall) side, so the wall-based flood fill merges it into
  the page background before it ever becomes its own region. The build
  order calls for tracing a porch to its slab edge instead (a separate
  line from the wall network) - not yet built; needs its own real-data
  investigation first.
- **The raster path produces no `wall_segments` rows.** The barrier
  mask doesn't carry per-wall thickness/orientation the way the vector
  path's double-line measurement does. A sheet geometry-ed via the
  raster path simply has none - the vector fallback path (still used
  when a sheet has no solid wall-fill tone) is unaffected.
- **Garage/porch/attic classification is name-keyword-based**
  (`classifyRoomKind`), not a geometric or schedule-based determination
  - matches both real sheets in this set but hasn't been tested against
  a sheet with different naming conventions.

## 2026-12-27 — Room naming on a real sheet, with real OCR (Schneider A3.0)

The real-sheet tests above grade **geometry only**: they pair traced regions with golden rooms by shape and never run OCR naming. Naming was first exercised on a real sheet in the 2026-12-27 live test, where only 6 of about 20 regions got a name. Re-run offline (same `tryRasterRoomGeometry` + `ocrCropText` + crop renderer the app uses, `lib/__tests__/local-fixtures`, golden scale):

| Run | Change | Regions named | Bad names |
| --- | --- | --- | --- |
| Live test | none | 6 | truncated ("BATHRO", "PANTR"); "Dining Room" at 347.5 sf |
| 1 | crop renderer: `captureBeyondViewport: false` | 15 | word fragments as extra names ("PANTR + TRY", "ROOM #2 + BATHRO + BATH") |
| 2 | one OCR crop per label block, fragment names dropped | 16 | clipped edge letters ("LINE", "SHELVE", "MUD RC") |
| 3 | crop padded by glyph height | 18 | neighbours' labels pulled in ("CUSTOM FISH FOYER LNE") |
| 4 | label OCR reads only the centered label | **16, all correct** | none |

**Root cause of the live failure:** the SAME crop alternated between the drawn sheet and solid gray (stdev 48 → 0 → 0 → 48 → 0 at zoom 3, 2 and 1, at any wait). Puppeteer's default `captureBeyondViewport` resized the page for each clipped screenshot and Chrome's PDF viewer repainted from scratch, so most label crops OCR'd as blank. This also affected the scale gate's dimension-string and scale-bar OCR, which use the same renderer. Guarded by `lib/__tests__/floorPlanRender.realSheet.test.mts` (fails without the fix).

**Final run (4), 119 OCR calls, about 4 minutes:**

| Traced name | Net sf | Golden | sf |
| --- | --- | --- | --- |
| DINING ROOM + KITCHEN | 349.2 | Dining Room + Kitchen (open plan, flagged for a split) | 348.8 |
| MASTER BEDROOM | 226.0 | Master Bedroom | 225.5 |
| LIVING ROOM | 379.7 | Living Room (golden excludes the fireplace chase) | 369.8 |
| PANTRY | 58.4 | Pantry | 57.9 |
| UTILITY ROOM | 83.4 | Utility Room | 82.9 |
| MASTER BATHROOM | 153.8 | Master Bathroom | 153.2 |
| HALLWAY | 193.9 | Hallway | 192.9 |
| MUD ROOM | 44.1 | Mud Room | 43.8 |
| STUDY | 102.9 | Study | 102.4 |
| FOYER | 99.6 | Foyer | 99.5 |
| BATHROOM #2 | 65.9 | Bathroom #2 | 65.3 |
| BEDROOM #2 | 131.5 | Bedroom #2 | 131.5 |
| STAIRS | 92.6 | Stairs | 91.9 |
| 2-CAR GARAGE | 531.2 | 2-Car Garage | 530.7 |
| MASTER CLOSET | 135.4 | Master Closet | 134.9 |
| CUSTOM FISH TANK | 10.0 | (built-in fixture, not a golden room) | - |

Flagged for a person, not guessed: hall closet 14.7 sf (its only label is "LINEN", which the filter treats as a shelf callout), master toilet room 17.4 sf (its two label crops did not read as a room name), Bedroom #2 closet 11.4 sf (no label inside it). Porches are still not traced (open sides, known gap above).

**Known limitation, not fixed:** the sheet-total check compares the summed room interiors with the sheet's printed "A/C" figure, which is measured to the outside of framing. Even the golden rooms sum to 2,142.8 sf against the printed 2,350 sf (8.8% under), so the check can never pass on this sheet and every room stays "needs confirmation". Comparing like with like needs the outer building outline, which is not built yet.

## 2026-12-28 — True-vector room geometry (`lib/vectorWallGeometry.ts`), not yet wired in

Per the Summit Takeoff Output Standard's Rule 1 ("Trace, never paint"), a
room-geometry path that reads the PDF's own content stream and never
rasterizes. Walls are the gray (`#a4a4a4`) **fill rings exactly as drawn**;
every black line is only **evidence** for closing an opening (door leaf at
a jamb, dashed header, glass/door lines spanning the gap) - a port of the
raster module's `closeOpenings` rules, plus two vector-only rules: a
**stair edge** (≥3 evenly spaced treads, 0.7–1.1ft apart, spanning the gap)
and **square columns run both ways** (porch beams). Junction gaps (measured:
nearly all 0 or under 0.1ft) are sealed with a 0.1ft morphological close in
vector space. Unions use `clipper-lib`; `polygon-clipping` crashed on this
geometry through six mitigations (see the module header for the full
record of dead ends, including the wrong "black double lines are walls"
theory, which put Master Bath at 81% of golden).

Scored against the same golden files and the same bar as the raster
real-sheet test (`lib/__tests__/vectorWallGeometry.realSheet.test.mts`):
every graded room within 5%/1sf, no undocumented merge, nothing merged with
outside, and the house+garage envelope within 1% of the printed total.

**A3.0** (scale 1/18 ft/pt = printed 1/4" = 1'-0"):

| Room | Golden (sf) | Raster (sf) | Vector (sf) | Vector diff |
|---|---|---|---|---|
| 2-Car Garage | 530.7 | 531.2 | 530.9 | +0.0% |
| Living Room | 369.8 | 379.7 | 379.2 | +2.5% |
| Kitchen + Dining Room (open plan) | 348.8 | 349.2 | 349.0 | +0.1% |
| Master Bedroom | 225.5 | 226.0 | 225.9 | +0.2% |
| Hallway | 192.9 | 194.1 | 193.3 | +0.2% |
| Master Bathroom | 153.2 | 153.8 | 153.0 | -0.1% |
| Master Closet | 134.9 | 135.4 | 135.2 | +0.2% |
| Bedroom #2 | 131.5 | 131.5 | 131.3 | -0.2% |
| Study | 102.4 | 102.9 | 102.8 | +0.3% |
| Foyer | 99.5 | 99.6 | 99.4 | -0.1% |
| Stairs | 91.9 | 92.6 | 92.5 | +0.7% |
| Utility Room | 82.9 | 83.7 | 83.3 | +0.5% |
| Bathroom #2 | 65.3 | 65.9 | 65.8 | +0.7% |
| Pantry | 57.9 | 58.4 | 58.1 | +0.4% |
| Mud Room | 43.8 | 44.1 | 43.9 | +0.2% |
| Master Toilet Room | 17.2 | 17.4 | 17.1 | -0.4% |
| Hall Closet | 14.0 | 14.7 | 14.3 | +2.0% |
| Bedroom #2 Closet | 11.3 | 11.4 | 11.3 | +0.1% |

House + garage envelope: **2,902.1 sf** vs printed 2,903 sf (-0.03%).
Living Room is +2.5% in both pipelines: golden excludes the fireplace
chase, which neither traces as wall.

**A3.1** - all 13 golden rooms within 5% (12 of 13 within 1.7%):
Bedroom #5 105.0/105, Bedroom #4 123.5/123.5, Bedroom #3 120.0/120, their
closets 11.3/11.2, 11.3/11.2, 12.2/12.2, Bathroom #3 45.0/45, both vanities
20.0/20, Bathroom #4 45.0/45, Upstairs Hall 104.2/108 (-3.5%), Stairs
(upper) 82.9/81.5 (+1.7%), Unfinished Attic 240.4/240.4. Envelope
**1,027.0 sf** vs printed outside-of-framing 1,027 sf.

**Porches now enclose but are not graded** (same exclusion as the raster
test): beam lines close as headers, so the region is measured to the beam,
while golden measures to the solid slab-edge line ~0.46ft outside it.
Back 317.5/342.9 (-7.4%), Front 138.1/159 (-13.1%), Side 29.7/35 (-15.1%).
Moving a porch's boundary out to its slab line is open work.

**Not done yet:** wiring into `app/api/drawings/extract/route.ts` (raster
remains the production path), room naming, and the sheet-total check. The
traced outline already yields the envelope the sheet-total check needs.

Verification (2026-12-28): `tsc --noEmit` 0 errors; eslint 0 problems on
the new files; `vitest run` 47 files / 690 tests passed (one unrelated
in-progress paid-API diagnostic from a parallel session excluded).
`next build` not run - nothing imports this module yet, and a parallel
session was using `.next/` at the time.

## 2026-12-28 — Live full re-extraction after the scale-gate and naming fixes (Schneider A3.0 + A3.1)

Live Supabase DB, local production build, test project only. Scale gate method 3 rewritten (see `lib/scaleGate.ts` `detectDimensionLineCandidates`).

| Sheet | Stated | Dimension check | Status |
| --- | --- | --- | --- |
| A3.0 | 1/4" | 11 of 19 reads agree, 0.05551 ft/pt (both axes) | confirmed (person's saved decision; methods now agree too) |
| A3.1 | 1/4" | 10 of 19 reads agree, 0.05556 ft/pt (both axes) | **confirmed by methods, no person** |

A3.1 rooms vs `golden-A3.1.json`:

| Traced | sf | Golden | sf |
| --- | --- | --- | --- |
| BEDROOM #5 | 104.6 | Bedroom #5 | 105 |
| BEDROOM #4 | 123.1 | Bedroom #4 | 123.5 |
| BEDROOM #3 | 119.6 | Bedroom #3 | 120 |
| BATHROOM #3 | 45.3 | Bathroom #3 | 45 |
| BATHROOM #4 | 45.4 | Bathroom #4 | 45 |
| UNFINISHED ATTIC | 240.4 | Unfinished Attic | 240.4 |
| STAIRS | 189.3 | Upstairs Hall 108 + Stairs, upper 81.5 | 189.5 (one open region, one label) |

Flagged for a name, not guessed: three bedroom closets (11.3, 11.3, 12.2 sf), two vanity alcoves (20.1 sf each). Sheet-total check: A3.0 passes (outline 2,902 vs A/C 2,350 + garage 553); A3.1 unresolved (1,020 vs A/C 688 + attic 255 = 943; the stair opening is inside the outline but not in A/C).

## 2026-12-28 — Hall/stair split, open-sided porches, per-viewport scale

Closed the remaining takeoff gaps from the live re-extraction above. Production measurement now prefers true-vector wall-fill geometry (`lib/vectorRoomGeometryStage.ts`), with raster fill-tone as fallback.

- **Hall/stair split.** A stair flight's evenly spaced treads close the gap at the head of the flight (`stair edge` in both `lib/vectorWallGeometry.ts` and `lib/rasterRoomGeometry.ts`). The hall and stair become two regions. Without tread evidence the opening stays open — no invented wall. The earlier live A3.1 result (one 189.3 sf region named STAIRS) was the raster path, which did not yet use this rule.
- **Open-sided porches.** Slab-edge strokes that touch the building (and are not ticked dimension lines) become the porch boundary. A porch already closed at its beam is re-traced with the beam dropped and the slab kept, so the outline follows the slab. Porches are kind `porch`, never counted as conditioned area, and stay UNRESOLVED. The house+garage sheet-total outline excludes them.
- **Per-viewport mixed scale.** Dimension reads are clustered by page position (`lib/viewportScale.ts`). Each cluster is calibrated on its own strings (3 agreeing, both axes, 1% — same tolerance as the sheet gate). When every cluster confirms a different scale, each viewport is measured at its own ratio and a room is kept only in the viewport that owns its pin. If a cluster cannot be confirmed, the sheet stays blocked rather than leaking one drawing's scale into another. NTS and unreadable notations still block the whole sheet.
- **CI.** `.github/workflows/ci.yml` now runs `npx next typegen` before `npx tsc --noEmit`, matching `main`.

Verified with deterministic synthetic tests in `lib/__tests__/roomTakeoffGaps.synthetic.test.mts` (hall/stair split, porch slab tracing, mixed-scale viewports, rotation/mirror). Real-sheet fixtures were not present in this environment, so the git-ignored real-sheet tests skipped. No tolerance was loosened.

**Follow-up:** a local real-sheet run of `rasterRoomGeometryStage.realSheet.test.mts` found 37 false-positive `UNRESOLVED PORCH` rooms from dimension-line / witness-line bands (thin strips ~1.2-1.5 ft deep with repeating ticks). Porch tracing now drops ticked dimension networks and witness lines, rejects high-aspect / shallow strips, and requires the candidate to abut the building wall. Unlabeled regions, including unlabeled porches, stay out of `rooms[]` and are reported in `unresolvedNotes` when OCR finds no name. Synthetic regressions cover dimension bands around a building (0 porch polygons) and empty OCR (`rooms: []`).

## 2026-12-29 — Measured takeoff feeds the load calculation

The geometry path stored `net_area_sqft` and left Manual J on the AI's `floor_area_sqft`. Outside walls still came from the vision pass, which copies a room's printed width onto both opposite walls even when those walls are inside.

Closed on `cursor/room-takeoff-gaps-2686`:
- `lib/roomArea.ts` — measured size is used automatically only when every check passes; otherwise a person picks. A size a person typed is never replaced.
- `lib/exteriorWalls.ts` / `lib/roomWalls.ts` — each room gets only the walls that face outdoors or an unheated space, plus schedule-checked glass. Same five review rules.
- Drawing review shows FloorAreaReview / WallReview / FloorsReview. Apply writes the settled numbers onto rooms.

Verified with unit tests (`roomArea.test.mts`, `roomWalls.test.mts`). Real Schneider fixtures and a live extraction were not available in this environment.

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
