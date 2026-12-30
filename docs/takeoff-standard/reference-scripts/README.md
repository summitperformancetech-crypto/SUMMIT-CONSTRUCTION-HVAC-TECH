# Reference scripts: read, do not ship

These are the scripts that made the 35-page sample packet. They prove each method works, but they are **tied to one plan set**: sheet numbers, offsets, layer names, room ids and window positions are typed in, and some areas were closed by hand.

Use them to see *how* a trade was measured. Re-implement the method in `engine/` with nothing project-specific in code.

They will not run as they are. They expect cached files and paths that are not included.

| Method | Files |
| --- | --- |
| Read layers and annotations | `ext.py`, `ann.py`, `lib.py` |
| Clean vector base sheets | `basepdf.py` |
| Joists, rafters, beams from dashed lines | `calc.py`, `calc2.py`, `lib.py` (`chain`, `groups`) |
| Hips, valleys, ridges, rakes, eaves | `calc2.py`, `c3.py` |
| Roof planes | `roofg.py` |
| Rooms and wall deductions | `rooms.py`, `roomg.py`, `qty.py` |
| Stone and siding faces on elevations | `faces.py`, `geo.py` |
| Insulated wall on elevations | `insel.py`, `insg.py` |
| Electrical symbol counts | `e1.py`, `e2.py`, `sheet3.py` (`elec`) |
| Lumber stock lengths | `q.py` |
| Air barrier, stud packs, top plates | `airg.py`, `airq.py`, `air.py` |
| Penetrations | `leakq.py`, `leaks.py` |
| Page layout and wording | `kit.py`, `sheet1.py`, `sheet2.py`, `sheet3.py` |

`roomg.py` still builds rooms from a pixel mask. **Do not copy that part.** Use wall-graph polygons from pipeline v2.
