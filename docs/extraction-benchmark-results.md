# Takeoff Pipeline — Benchmark Results

## v3 (2026-12-27): rooms traced from real wall shapes

Replaces the pixel flood-fill for room outlines, names and scale. Everything
under "v2 history" below describes the old method and is kept as a record.

Measured against rooms worked out by hand. The drawings and answers are
private and stay in the git-ignored `reference/takeoff/`; the test is
`lib/__tests__/realSheets.test.mts` and it skips when they are missing.

| Sheet | Rooms right (2% or 1 sf) | Outside of framing | Printed |
|---|---|---|---|
| Set A, A3.0 (CAD export) | 20 of 20 | 2,903.7 sf | 2,903 |
| Set A, A3.1 | 13 of 13 | 1,027.6 sf | see note |
| Set B, main floor (CAD export, second drafter) | 30 of 34 | 4,983 sf | 4,967 |
| Set B, bonus level | 3 of 4 | 794 sf | not comparable |
| Sets C and D (pasted pictures, a paper scan) | none, refused | none | — |

Note: A3.1 prints A/C 688 and attic 255. The traced figure also holds the 82 sf
stair opening, which the first floor already counts.

**Scale.** Up to 14 written dimensions are compared with their drawn lines and
at least 3 must agree in both directions. Set B: 13 of 14 and 14 of 14 agree,
read from the PDF's own text. Set A's lettering is drawn as strokes and needs
OCR; the label pictures were checked by eye, not with the live model.

**What is not proven**
- Both CAD sets were used to tune the tracer. Accuracy on a new drafter is unknown.
- No live run with the Anthropic API or Supabase was made for v3.
- The tracer splits one room in two where a door swing crosses it, and joined a
  bath to its entry (5 of 38 on Set B). Any room that opens into an unnamed
  space is held at 0.6 confidence with a note, even when the sheet total passes.
- Porches are not measured. Detached wall groups are reported, not traced.
- Window and door HEIGHTS come from the AI's copy of the schedule. The width is
  checked against the plan, the height is not.
- Not measured: gable and vault height, attic knee walls, upper walls hidden by
  a lower roof, windows marked ABOVE or shown only on elevations. The review
  screen lists vaulted rooms and ABOVE windows.
- Which rooms sit under another floor. Lining the plans up by wall position
  matched only 32-40%, so a person marks them once per drawing.

**Outside walls, windows and doors** (`lib/exteriorWalls.ts`, `lib/roomWalls.ts`),
against a separate hand takeoff of the same two CAD sets:

| | Set A floor 1 | Set A floor 2 | Set B floor 1 | Set B floor 2 |
|---|---|---|---|---|
| Glass, app (sf) | 479 | 114 | 654 | 72 |
| Glass, by hand (sf) | 479 | 90 | 679 | 78 |

The differences: Set A floor 2 repeats a 24 sf stair window drawn on both plans
(flagged for review); Set B leaves out windows marked ABOVE (listed in the
notes). Where the hand takeoff lists an outside wall for a room, the app's length
is within 0.8 ft, with three exceptions: two neighbors on Set A that divide the
same wall differently, a bath on Set B whose label sits outside its outline, and
the Set B bonus room. Upstairs walls that back onto an attic with no label on the
plan are counted as outdoor walls, which overstates their load: the bonus room
gets 31 ft on its right side where 15 ft faces outdoors. Set A's tags are drawn as strokes:
all 50 were found and checked by eye, and typed in for this test, not read live.
The same five rules below apply to walls.

**Which floor area the load calculation uses** (`lib/roomArea.ts`)
1. Measured and every check passes: the measured size, automatically.
2. Measured but in doubt (possible split room, open space with two names,
   repeated name, floor total not matched to a printed area within 1%): a
   person picks in drawing review, and the project cannot advance until then.
3. Not measured: a person enters it. The AI reading is shown, never used alone.
4. A size a person typed, picked or approved is never replaced by the app.
5. Drawings extracted before this existed behave as they did.

Decisions are rows in `field_resolutions`; there is no migration.

---

# v2 history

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
