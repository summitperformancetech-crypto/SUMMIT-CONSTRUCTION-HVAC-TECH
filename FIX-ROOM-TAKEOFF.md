# Fix the room takeoff (Stages 2 to 6)

You are working in the Summit HVAC repo. Room geometry on the Schneider sheet A3.0 is badly wrong. Replace the method, prove it against measured answers, and do not report success on anything less than the acceptance test below.

## Read first

- `PHASE.md`, `CLAUDE.md`, `AGENTS.md`
- `lib/pdfRoomGeometry.ts`, `lib/roomGeometryPipeline.ts`, `lib/scaleGate.ts`, `lib/floorPlanRender.ts`
- `app/api/drawings/extract/route.ts` (scale gate near line 238, geometry call near line 771)
- `docs/extraction-benchmark-results.md`
- Two files supplied with this prompt (both live in `lib/__tests__/local-fixtures/`, which git ignores; they are private client data and never get committed):
  - `golden-rooms.json`: the measured answer for all 19 interior spaces (garage included) plus three porches, with outlines in 0 to 1 page coordinates
  - `takeoff_reference.py`: a working tracer that passes on this sheet

**Check your starting point.** These notes were written from GitHub `main` at `d6a833f`. The last benchmark page cites commit `c00ef37`, which is not on GitHub. Run `git status` and `git log -5` first. Work from the newest local code, keep its fixes (including the OCR concurrency fix), and expect line numbers to differ.

**Privacy.** The GitHub repo is public. Do not commit the client's drawing, the PDF, or a render of it. Keep them in a git-ignored local folder and have the real-sheet test skip with a clear message when they are missing.

## What the result must be

Sheet A3.0 prints: A/C 2,350 sf, garage 553 sf, porches 564 sf.

| Check | Hand measured | Reference script | Last app run |
|---|---|---|---|
| House + garage, outside of framing | 2,901 sf | 2,902 sf | not computed |
| Garage, clear | 530.7 sf | 531.2 sf | 249.9 sf |
| Living room | 369.8 sf | 379.7 sf (includes the 10.9 sf fireplace chase) | missing |
| Master bedroom | 225.5 sf | 226.0 sf | missing |

## What is wrong in the code

Convert to feet at 1/4" = 1'-0" on this 36 x 24 sheet: the page is 144 ft wide and 96 ft tall.

1. **Limits are page fractions, so they change with direction.** `bridgeDoorGaps(..., 0.006, 0.028)` closes gaps up to 4.0 ft across the page but only 2.7 ft up and down it. The second call, in `buildBarrierGrid` (`0.02`), allows 2.9 ft and 1.9 ft. A 3'-0" door in a vertical wall is never closed, and neither are the 6 ft French doors, the 16 ft cased opening or the 18 ft garage door. Rooms leak into each other or outside.
2. **Small rooms are thrown away.** `minRoomAreaFrac` 0.0018 is about 25 sf here. The toilet room (17), hall closet (14) and bedroom closet (11) can never appear.
3. **Walls are guessed from line pairs.** `doubleLineWalls` accepts any parallel lines 0.15 to 1.7 ft apart. That includes stair treads, counters, shelving and the brick line. On this sheet the walls are drawn as solid gray fill, which is a direct signal the code ignores: `parsePageSegments` tracks stroke color only and never separates a fill from a stroke.
4. **Outlines are blurred.** `regionToPolygon` simplifies by 0.004, which moves edges up to 0.6 ft across and 0.4 ft up and down.
5. **Labels are borrowed from neighbors.** `discoverRooms` attaches any text within 0.012 of an outline, about 1.2 to 1.7 ft, which reaches through the wall into the next room. This feeds bad names and false "compound" splits.
6. **Open areas are split by nearest label.** `splitRegionByLabels` draws lines that are not on the drawing.
7. **The scale check picks one candidate and quits.** `detectDimensionCheckCandidate` returns the longest line that has any text nearby, which is how it read "553 S.F.". `parseDimensionLabelToFeet` also rejects `85'-Ø"` (this drafter's slashed zero), `10'-5½"` and any crop holding more than one line of text.
8. **Confidence is a constant.** Every single-label room gets 0.9 whether it is right or not. That is why a 250 sf garage was shown as confirmed. Nothing compares results with the areas printed on the sheet.

## Build it in this order

### 1. Lengths in feet
Every threshold in the geometry code becomes feet, converted with the confirmed scale, separately for x and y. No page-fraction thresholds remain in the room path.

### 2. Scale gate
- Collect at least 8 dimension-line candidates, longest first. Require a tick or arrow at both ends. Exclude the sheet border and title block.
- Read each label. Normalize `Ø` and `ø` to `0`, handle `½ ¼ ¾ ⅛` and stacked fractions, and test each line of a multi-line read separately. Reject text containing `S.F.`, `SQ`, `CLG` or `HDR`.
- Take the ratio most candidates agree on, within 1%, with at least 3 agreeing and at least one from each direction.
- That counts as one independent method. With stated scale it satisfies the existing two-method rule. Keep that rule.
- On A3.0 it must confirm, using strings such as 85'-0" and 58'-10". At 96 dpi the answer is about 23.94 px per ft.

### 3. Walls from fill
- Render the page to grayscale at 96 dpi with the existing renderer and find the wall tone: the mid-gray with the most solid 3x3 coverage. Do not hard-code it. Alternatively read it from the PDF fill operators, if you confirm by dumping them that the walls are real fills.
- Keep solid wall pieces, drop columns and specks, and keep only the building cluster.
- If a sheet has no solid wall tone, fall back to the current line-pair method and mark every room on that sheet UNRESOLVED. Do not present the fallback as measured.

### 4. Close openings using evidence
Port the logic in `takeoff_reference.py`. From each free wall end, follow the wall's own line to the next wall and close the opening only if the drawing shows one of these:
- a dashed header
- window or door lines running across it
- a door leaf hinged at either end

A corner or tee is not a free end. From a corner, accept only a true dashed header or two or more glass lines. A dimension extension line passing through is not evidence. Do not go back to a blanket "close any gap under X".

### 5. Rooms
- Rooms are the enclosed regions, traced to wall faces. No dilation. Simplify by no more than 0.05 ft and snap to right angles.
- Minimum size is 6 sf. Keep unnamed regions of 6 sf or more and flag them. The 10.0 sf region here is the fireplace chase; do not drop it silently.
- Garage and porches are their own kinds and never count as conditioned area. Porches have no walls, so trace the slab edge and mark them UNRESOLVED for now.

### 6. Names
- Attach a label only if its center is inside the outline.
- Group a name with the ceiling height under it and OCR them as one crop.
- Pull out `NN'-NN" CLG.` as ceiling height. A name must contain letters and must not be a dimension, a sheet tag such as `10/A8.0`, a door or window mark, or a fixture note (LINEN, SHLVS, REF, DW, KNEE SPACE, SHELVES).
- Prefer an exact match to the room names the whole-document pass already found.
- If one region holds two real room names, keep it as **one** region with the correct total area, list both names, and ask the user to place the split. Kitchen + Dining Room is the case here, 349 sf. Do not split by nearest label.

### 7. Check against the sheet
- Read the printed area totals from the title line.
- Compute the outside-of-framing area for house and garage. Give the shared wall to the house.
- Within 1%: pass. From 1% to 3%: show a warning. Over 3%, or no printed total: the sheet stays UNRESOLVED and the difference is shown to the user.
- A room is "confirmed" only when scale is confirmed, its outline is closed, it has exactly one valid name, and the sheet total passes. Remove the fixed 0.9.
- Never adjust geometry to make a total match.

## Acceptance test

Add a vitest covering all of this:

1. Synthetic plans at two page shapes: a 3 ft door in a horizontal and in a vertical wall, a 16 ft dashed opening, an 18 ft garage door, a 12 sf closet, stair treads, and a dimension line crossing a hallway. No rooms merged, none invented.
2. The same synthetic plan rotated 90 degrees and mirrored gives the same areas within 0.5%.
3. Dimension text cases from item 7 above.
4. A plan whose computed total is 10% off its printed total must not produce any confirmed room.
5. Real sheet, local only, against `golden-rooms.json`:
   - every interior space within 5% or 1 sf, whichever is larger
   - Kitchen + Dining Room compared as one region
   - no other merged rooms, and no extra **named** rooms
   - house + garage within 1% of 2,903 sf
   - every printed room name read correctly

To see the reference pass first:

```
python3 takeoff_reference.py PAGE6_AT_96DPI.png 23.94 golden-rooms.json
```

It must end in `PASS`.

## Rules

- `golden-rooms.json` is for tests only. Production code must never read it, and nothing may be tuned to a room name, a coordinate or this project.
- Do not loosen a tolerance or edit the golden file to get a pass. If something will not pass, stop and report which room, the numbers, and why.
- Run it on page 7 (A3.1, second floor) and report the result as unverified, because no measured answer exists for that sheet yet.
- Finish with lint, typecheck, the full test suite and a build. Paste the real output.
- Report a table of room, expected, actual and difference for A3.0, plus an overlay image saved outside the repo.
- Update `docs/extraction-benchmark-results.md` and `PHASE.md`. Correct the older "17 of 18 rooms" claim in `lib/pdfRoomGeometry.ts`: it was about names, and the areas were never checked.
- Commit on a branch. Do not merge or deploy until John has looked at the overlay.
