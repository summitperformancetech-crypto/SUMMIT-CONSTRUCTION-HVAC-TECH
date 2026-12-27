# Summit takeoff output standard, v1.0

This is the **minimum** quality for any takeoff Summit produces. The approved example is `visual-standard/Summit Takeoff Packet - Investor Edition.pdf`. If code and this document disagree, fix the code.

## 1. The seven rules

1. **Trace, never paint.** Areas are closed shapes built from the drafter's lines. Pixel fills are banned. On the first sample they counted trim and posts as siding and overstated it by 34%.
2. **One shape, one number.** The area printed on a face is that face's area.
3. **One ledger.** Every number comes from one record with its source, basis and status.
4. **Say how you know.** Every line is Measured, Counted, From plan, Estimate, Confirmed or Open.
5. **Never guess.** Conflicts and gaps are shown and block the packet until a person decides.
6. **Check it a second way.** Compare against a printed figure or a different method, and print the result even when it is not perfect.
7. **Every elevation, every time.** Any trade on an outside wall shows all four elevations.

## 2. The process

| Step | What happens | Stops when |
| --- | --- | --- |
| 1. Index | Read each title block | A sheet cannot be classified |
| 2. Scale | Stated scale, scale bar and a long dimension must agree within about 1% | They disagree, or "NTS" |
| 3. Layers | Read CAD layers and give each a role | A needed role is missing |
| 4. Clean base | Rebuild each sheet as vectors with only the layers the trade needs | |
| 5. Register | Line sheets up by matching lines of equal length and direction | Under 30% match |
| 6. Measure | Build shapes, count symbols, read schedules | Shapes do not close, or counts disagree |
| 7. Ledger | Save value, unit, status, basis, sheets, formula, inputs | A number has no source |
| 8. Draw | Fills, then linework, then outlines, then tags | |
| 9. Lint | Automatic checks (section 7) | Any finding |
| 10. Look | A person compares pages with the standard | Anything looks wrong |

## 3. How each trade is measured

| Trade | Method | Watch for |
| --- | --- | --- |
| Roof planes | Close the roof lines into faces. Area x slope factor, sqrt(1 + (pitch/12)^2) | Pitch text can lose its fraction. Ridges may be labeled but not drawn |
| Roof edges | Hips and valleys: plan length x sqrt(1 + (pitch/12)^2 / 2). Rakes: plan length x slope factor | Tell hips from valleys by the nearest label or by geometry |
| Joists, rafters | Join consecutive dashes on the same line into one member, then count. Group by size label | Ladder blocks and purlins share the layer |
| Beams, headers | Outline size and label | Same text can sit on two members |
| Wall framing | Centerline length by plate height. Studs: 1 per foot + 2 per opening + 5% | Estimate, never Measured |
| Lumber order | Pack lengths into stock sizes, longest first | No waste is included. Say so |
| Sheathing, housewrap | Plan wall length x height + gables | Elevations hide wall behind lower roofs |
| Drywall | Room perimeter x its own ceiling height, less openings. Both faces of inside openings | Deduct wide open passages between rooms |
| Insulation, walls | Plan length x height, less openings, for walls between heated and unheated space | Order from the plan. The elevation shows only what is visible |
| Insulation, ceilings | Rooms with attic directly above, by overlaying floors | Never infer from joists |
| Insulation, elevations | Look straight in from each side to find the room behind the wall. Shade to its ceiling height | Garage, attic and porch walls get none |
| Stone and siding | Close wall faces on each elevation, then classify by texture density inside each face | Cut out trim, rakes, posts, windows and doors |
| Paint | Drywall and siding areas, plus trim. Gallons = area x coats / coverage | Prefinished siding needs none |
| Electrical | Count symbols by shape and size, then compare with text labels | Exclude the legend. 3-way switches come in pairs across floors |
| Plumbing | Count fixtures. Pipe is an allowance | Hose-bib marks can be supply boxes |

### Air sealing (part of insulation)

The boundary is the line around heated space. It includes the wall to the garage and the wall to an unfinished attic. It excludes garage outside walls, windows and doors.

| Item | Rule |
| --- | --- |
| Windows | All four sides of the rough opening |
| Doors | Jambs and head. Threshold separately, two beads |
| Sill plate | Boundary length less doors. Gasket plus two beads |
| Top plate, outside walls | Boundary length per floor, two beads |
| Top plate to drywall | Room perimeters under attic, less wide passages |
| Rim and mid band | 2nd-floor boundary x floor depth |
| Ganged studs | Estimate: one joint per jamb, two at openings 5 ft and wider, two per corner, two per partition |
| Ceiling holes | Count only those with attic directly above |
| Boxes | Outlets and switches in boundary walls |
| Tubs and showers | Wall length against the boundary x height |
| Bead yield | Tube volume / bead area. 28 oz gives about 86 LF at 1/4", 38 LF at 3/8" |

Bead sizes, waste and yields are assembly defaults, versioned and editable by the org.

## 4. Packet contents

Cover, then:

| Sheets | Content |
| --- | --- |
| T0.1 | Summary table, status key, items needing a decision, accuracy checks |
| T1.x | Roof planes with schedule. Roof edges and quantities |
| T2.x | Roof framing, each ceiling level, walls per floor, purchase list by stock length |
| T3.x | Drywall per floor, room schedule, opening deductions |
| T4.x | Insulation plans and four elevations. Air sealing plans, top plates from the attic, four elevations, penetrations, details |
| T5.x | Interior paint per floor |
| T6.x | Stone and siding on four elevations, area on each face |
| T7.x | Exterior paint, four elevations |
| T8.x, T9.x | Electrical and plumbing per floor |
| T10.1 | Cross-checks, what the plans leave open, verification status |

Leave out a sheet that has no data. Never print an empty one.

## 5. Page design

**Page:** 17 x 11 in landscape (1224 x 792 pt). Margins 28 pt.

| Zone | Position (pt from bottom-left) |
| --- | --- |
| Header bar | y 742 to 792, black, 2 pt gold rule under it |
| Drawing area | x 28 to about 806, top at y 728 |
| Right column | x 822 to 1196 (374 wide) |
| Key-number strip | y 41 to 99, 4 or 5 tiles |
| Footer rule and text | y 30 and below |

**Header:** emblem, SUMMIT wordmark, legal company name, sheet title, plan sheet reference, phone and web, sheet number.

**Footer:** company, phone, web, project line, date, "AI-measured. Verify before ordering or bidding.", sheet and page number.

**Type:** Oswald for titles and big numbers. Liberation Sans for the rest.

| Text | Size |
| --- | --- |
| Sheet title / sheet number | 18 / 20 |
| Tile number | 22 |
| Table text | 8.4 to 10.5 |
| Paragraphs | 8.8 to 11 |
| Labels on drawings | 5.4 to 7, bold |

**Color:** black #080808, ink #1B1F23, gold #A97C2C, light gold #C99A4B, gray #5F6870, rules #CDD2D6, tile #F5F3EE.

**Status color:** Measured and Counted #16874A, From plan #0C7C86, Estimate #1F63C4, Confirmed #8A35B5, Open #C25A00. Always print the word too, so color is never the only signal.

## 6. Drawing rules

- True scale, with the scale printed: 1/8" = 1'-0" for first floors and elevations, 3/16" for smaller floors.
- Draw in this order: watermark, fills, linework, outlines, tags. The watermark is about 6% strength.
- Linework is vector, gray .1 to .6, about 80% of its original weight. Drop dimensions, notes, title blocks and unrelated layers.
- Flat, muted fills. Hatch only for insulation. Neighboring shapes never share a shade.
- Windows, doors, trim, rakes and posts stay unfilled.
- Set room names in one style with the ceiling height below. Use the room number when the name does not fit.
- Every drawing has a numbered title bubble, a name, a scale and a color key beside it.
- Elevations show floor and plate lines with heights.
- Dashed lines mean hidden behind something. Say so on the sheet.
- Clip out neighboring drawings, legends and stray lines.

## 7. Release checks (all automatic, any finding blocks)

`overflow`, `off-page`, `overlap`, `tile-too-wide`, `key-off-page`, `bad-status`, `forbidden-text`, `picture-disagrees`, `no-source`, `page-count`.

Then a person looks at every page.

## 8. Wording

- Plain words. Short sentences. Say what to do and why.
- Never print internal words: draft, TODO, AI model names, file names, or a staff member's name on client copies.
- Say what is not included and what the plans do not show.
- Never claim hand verification that did not happen.

## 9. Editions

| | Internal | Client | Showcase |
| --- | --- | --- | --- |
| Client name and address | Yes | Yes | No |
| Change history | Yes | No | No |
| Open items | Yes | Yes | Yes |
| Estimate labels and disclaimer | Yes | Yes | Yes |

A showcase packet needs permission from the drafter and the owner of the plans.

## 10. Mistakes already made (turn each into a test)

| What went wrong | Rule |
| --- | --- |
| Pixel shading spilled over trim and roofs | Trace shapes from lines |
| Siding overstated 34% | Cut out trim, rakes and posts |
| Outlets reported as "not drawn" | Search for every legend symbol before saying none |
| Attic over the garage read as living space | Overlay floors, never infer from joists |
| Drywall overstated 12% | Deduct wide passages |
| Sheathing understated 10% | Use plan lengths, not visible elevation |
| 5 hose bibs instead of 3 | Read the symbol's location |
| Odd count of 3-way switches | Pair them across all floors |
| Company name and logo text differed | Take the legal name from the org record |
| Room names printed as black boxes | Drop label layers and set names yourself |
| Labels and tables overlapped | Lint for overlap |
