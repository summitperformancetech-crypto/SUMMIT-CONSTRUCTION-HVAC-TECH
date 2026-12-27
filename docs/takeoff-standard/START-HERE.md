# Start here

This kit makes Summit produce the takeoff packet you approved as its minimum standard, and adds the estimating system around it. You paste prompts into Claude Code. It does the coding.

## Where things stand (checked 2026-12-27)

| Prompt | What it does | Status |
| --- | --- | --- |
| 1. Floor-plan extraction | Reads sheets, scale, walls and rooms | Built on the `fix-room-takeoff` branch. Not merged into `main` |
| 2. Takeoff conditions | Trade layers, heights, sheet links | Not started |
| 3. Takeoff packet | The branded packet, for any house | Not started. The roof example works |
| 4. Estimating system | Scope check, RFIs, changes, checks, export | Not started |

Estimating system v4 (2026-12-27) is folded in: prompts 2, 3 and 4 and `types/takeoff-packet.ts` (v2.4.0) carry its new rules. `estimating/ESTIMATING-REQUIREMENTS.md` maps every v4 group to Summit HVAC or Summit Precon and lists one open item: the scale gate checks per sheet, and v4 asks for per viewport.

## What is in here

| Item | What it is |
| --- | --- |
| `prompts/` | The four prompts |
| `SUMMIT-TAKEOFF-OUTPUT-STANDARD.md` | Process, methods, design and checks for takeoffs |
| `estimating/` | What the estimating system must do, and the original document |
| `visual-standard/` | The investor packet, as the picture to match. **Private** |
| `engine/` | Working code. It turns the raw plan PDF into the finished roof sheet |
| `types/` | Data definitions for the app |
| `benchmark/` | Numbers to compare against |
| `reference-scripts/` | The scripts behind the sample packet, to learn from |
| `local-fixtures/` | The client's plans and internal packet. **Private** |

Git ignores the private folders. The GitHub repo was public when this was written, so keep it that way or make the repo private.

## Step 1: Finish what is open

Open **VS Code**, then **File > Open Folder** and pick `summit-hvac`. Choose **Terminal > New Terminal**. Use only one terminal. Type `claude`, press Return, and paste:

```
Read docs/takeoff-standard/START-HERE.md. Do not build anything new yet.
1. Confirm git ignores docs/takeoff-standard/local-fixtures and docs/takeoff-standard/visual-standard/*.pdf. Prove it with git check-ignore.
2. Commit the rest of docs/takeoff-standard on its own. Do not push.
3. Tell me what is still open on the fix-room-takeoff branch, run all tests, and tell me whether it is ready to merge into main.
4. Add one line to CLAUDE.md pointing to docs/takeoff-standard as the minimum takeoff standard, and list prompts 2, 3 and 4 as the next work in PHASE.md.
```

## Step 2: Run the prompts in order

Start a fresh Claude Code session for each one. Paste this, then change the file name for the next:

```
Read docs/takeoff-standard/prompts/02-takeoff-conditions.md and carry out everything below its line. The types it needs are in docs/takeoff-standard/types. Follow it exactly and keep going until its report.
```

1. `02-takeoff-conditions.md`
2. `03-takeoff-packet.md`
3. `04-estimating-system.md`

Move on only when the report says all tests pass and the work is committed. Prompt 3 is large. If a session ends partway, start a new one and paste:

```
Continue docs/takeoff-standard/prompts/03-takeoff-packet.md. Check the git log, PHASE.md and docs/takeoff-engine-audit.md to see what is finished, then carry on with the next unfinished phase.
```

## Step 3: Judge the result yourself

Open the packet Summit made beside the one in `visual-standard/`. Then run a **different** house. That is the real test. If it needs hand fixes, it is not done.

## What to expect

- **Working now:** the roof sheet, start to finish, with 11 passing tests.
- **Still to build:** the other trades as general code, the app screens, the database, hosting and the estimating system.
- **Hosting:** the engine is Python, so it may need its own small server. Claude Code will ask before anything that costs money.
- **Pricing stays out of Summit HVAC.** It belongs in Summit Precon, which reads the quantity package Summit exports.
- **The v4 prompt in `estimating/precon-estimating-system-v4.md` can be used in chat on bids now.** It does not replace these prompts. Once the engine exists, its ledger replaces v4's Groups 2 to 4.
