// Recovers TRUE room geometry from a CAD-exported PDF floor-plan page,
// instead of asking a vision model to eyeball a bounding box.
//
// Diagnosed 2026-08-31 against Schneider: the plan sheets carry no text
// layer for room labels or dimensions (all outlined vector geometry), so
// every room name and position was an OCR / visual estimate - room names
// came out wrong ("BEDROOM #2" stored as "Bedroom 3", "HALLWAY" as
// "WALLHALL") and positions/shapes were axis-aligned bounding boxes whose
// centre is not inside an L-shaped room. But the page IS a vector export:
// ~11,600 real path constructions, ~40,000 line segments, in a coordinate
// system that maps exactly to lib/floorPlanRender.ts's 96px/72pt render.
// This module parses that geometry, isolates the wall lines, and
// flood-fills each room into a real polygon.
//
// Server-only: pulls in pdfjs and does heavy raster compute. Never import
// from a "use client" module.
//
// STATUS (2026-08-31, build 2): geometry-first pipeline works. Not yet
// wired into the extraction route or the diagram. Verified against
// Schneider A3.0:
//   - parsePageSegments: exact - 40,046 segments, 1:1 with the real
//     Chromium render (lib/floorPlanRender.ts). Solid.
//   - findTextRuns: clusters the vector glyph geometry into candidate
//     label blobs.
//   - buildBarrierGrid (connected-component wall isolation + surgical
//     bridgeDoorGaps): drops furniture / fixtures / text / dimension
//     marks; bridges only real gaps in wall lines.
//   - discoverRooms: flood a seed grid inside the building footprint ->
//     dedupe -> reject giant / leaked-superset regions -> attach the
//     text runs inside/near each region. NO AI position estimate.
//   - caller OCRs each region's label crop (isolated, high-zoom - far
//     more reliable than reading the whole dense sheet, which is the
//     root cause of the "BEDROOM #2" -> "Bedroom 3" / "HALLWAY" ->
//     "WALLHALL" misreads).
//   splitRegionByLabels: Voronoi-splits an open-plan region (kitchen +
//   hallway + foyer + ... connected with no walls between) into a
//   sub-polygon + pin per label.
//   discoverRooms also returns the barrier grid + wall-network bbox, and
//   rejects any region that leaked outside the building footprint (kills
//   the sheet-title text run).
//
//   RESULT (build 3, Schneider A3.0): 17 of ~18 rooms come back with a
//   correct NAME. CORRECTION (2026-12-27, FIX-ROOM-TAKEOFF workstream):
//   "correct polygon" above overstated what was actually checked at the
//   time - this was a names-only verification (each region's label
//   OCR'd correctly); no one had yet compared a single polygon's AREA
//   against hand-measured ground truth. When that comparison was
//   finally done (golden-rooms.json, a real hand-measured ground truth
//   for this same sheet), this module's own double-line-pair wall
//   detection turned out to be architecturally wrong for this sheet:
//   walls here are solid gray FILL, not a stroke pair, and 2 aggregate
//   "rooms" undercounted real heating load by 37%. The actual
//   area-verified geometry now lives in lib/rasterRoomGeometry.ts (the
//   primary path in production - see app/api/drawings/extract/route.ts),
//   which passes a real per-room area check against golden data on two
//   real sheets (rasterRoomGeometry.realSheet.test.mts). This module
//   remains the fallback for a sheet with no solid wall-fill tone - see
//   lib/rasterRoomGeometryStage.ts's own comment - and nothing below
//   this correction should be read as a verified area claim; it was
//   never checked against anything but room names.
//   Names all correct incl. "BEDROOM #2" / "BATHROOM
//   #2" (the whole-sheet extraction stored "Bedroom 3" / "Bathroom 3").
//   Only "STAIRS" is missed (open to the hallway, its label run OCRs
//   empty) - a tech nudge adds it.
//
// ORCHESTRATION RECIPE (belongs in the extraction route / lib/roomGeometryPipeline.ts
// - it needs the Anthropic client, which this module must not import).
// Updated for build 4's actual current signature (the version above,
// through "RESULT (build 3...)", predates isolateStructure and
// describes an older darkSegments-based discoverRooms call that no
// longer exists - left as history, not a usage example):
//   1. parsed = parsePageSegments(pdf, page)
//   2. textRuns = findTextRuns(parsed.segments)   // no size filter
//   3. { regions, grid, structure } = discoverRooms(parsed, textRuns,
//        { cellPx: 2, wallDilateCells: 2, seedGrid: 90 })
//      (isolateStructure(parsed, textRuns) runs internally when
//      `structure` isn't supplied - pass it explicitly only if the
//      caller also needs wall_segments rows from structure.wallSegments/
//      divisionSegments, to avoid tracing the page twice.)
//   4. per region: OCR one generous crop over its inside-polygon runs
//      (pad ~0.02, ~3x zoom - lib/floorPlanRender.ts's
//      renderPdfPageCropToPngDataUri). 1 name -> clean room. >1 name ->
//      compound.
//   5. per compound region: OCR each inside run individually (same
//      generous crop) to get name<->run-centroid, drop prefix fragments,
//      drop names already claimed by a clean region, then
//      splitRegionByLabels(grid, region.pin, thoseLabels).
//   6. match each {name, polygon, pin} to the extraction's room list by
//      normalized name (lib/fieldResolutions.ts's
//      normalizeRoomNameForMatch) to carry the Manual J data.
// Implemented by lib/roomGeometryPipeline.ts (takeoff-pipeline v2,
// Stages 3-6), which takes an injected async ocr(cropNorm)=>string
// callback (app/api/drawings/extract/route.ts's ocrCropText) rather
// than importing Anthropic here, per this module's own "must not
// import" rule above.
//
// STILL REMAINING, not built here either:
//   - STAIRS-class rooms with no legible label run (a tech nudge is the
//     documented fallback, not yet a UI affordance).
// pdfjs-dist ships an ESM build; the legacy entry (not the main one,
// which assumes browser APIs - Worker, DOMMatrix - unavailable in
// Node) is loaded by a plain literal dynamic import. Previously went
// through createRequire(...).resolve(...) first, on the theory that it
// would "resolve the exact legacy entry the same way in dev and on the
// server bundle" - diagnosed wrong building this module into
// app/api/drawings/extract/route.ts for the first time (takeoff-
// pipeline v2): pdfjs-dist has no package.json "exports" map, so the
// subpath resolves identically either way in plain Node, but
// Turbopack's production build cannot statically trace a
// require.resolve()-computed import() specifier at all ("server
// relative imports are not implemented yet") and separately refuses to
// mark it external (its own externalization path goes through
// require(), which fails on this ESM-only file: "would result in an
// error in Node.js"). A literal string dynamic import is what
// Turbopack's bundler actually expects and resolves correctly.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let pdfjsPromise: Promise<any> | null = null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function loadPdfjs(): Promise<any> {
  if (!pdfjsPromise) {
    pdfjsPromise = import("pdfjs-dist/legacy/build/pdf.mjs");
  }
  return pdfjsPromise;
}

// A single straight line segment in normalized [0,1] page space, with the
// stroke width (in device px at the page's own render scale) and the
// greyscale value of its stroke colour (0 = black wall, ~0.64 = the grey
// Schneider uses for some fixtures/furniture).
export type NormSegment = {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  widthPx: number;
  gray: number;
};

export type ParsedPage = {
  segments: NormSegment[];
  widthPt: number;
  heightPt: number;
  /** device px the page renders at (matches lib/floorPlanRender.ts). */
  renderWidthPx: number;
  renderHeightPx: number;
};

const PDF_VIEWER_DPI = 96;

type Mat = [number, number, number, number, number, number];
const matMul = (m: Mat, n: Mat): Mat => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];
const matApply = (m: Mat, x: number, y: number): [number, number] => [
  m[0] * x + m[2] * y + m[4],
  m[1] * x + m[3] * y + m[5],
];

// Parse every stroked/filled path on one page into flat line segments,
// in normalized [0,1] page space (page rotation already applied, so this
// lines up 1:1 with the rendered PNG). Bezier curves are flattened to
// their endpoint chord - fine for wall/room reconstruction, which only
// cares about straight partition lines.
export async function parsePageSegments(pdfBuffer: Buffer, pageNumber: number): Promise<ParsedPage> {
  const pdfjs = await loadPdfjs();
  const doc = await pdfjs.getDocument({ data: new Uint8Array(pdfBuffer) }).promise;
  try {
    const page = await doc.getPage(pageNumber);
    const viewport = page.getViewport({ scale: 1 }); // rotation-applied
    const widthPt = viewport.width;
    const heightPt = viewport.height;
    const renderWidthPx = Math.round((widthPt / 72) * PDF_VIEWER_DPI);
    const renderHeightPx = Math.round((heightPt / 72) * PDF_VIEWER_DPI);

    const ops = await page.getOperatorList();
    const OPS = pdfjs.OPS;

    let ctm: Mat = [...(viewport.transform as Mat)];
    const stack: Mat[] = [];
    let lineWidth = 1;
    let strokeGray = 0;

    const rawSegs: { p: [number, number][]; w: number; gray: number }[] = [];

    for (let i = 0; i < ops.fnArray.length; i++) {
      const fn = ops.fnArray[i];
      const args = ops.argsArray[i];
      if (fn === OPS.save) {
        stack.push([...ctm]);
      } else if (fn === OPS.restore) {
        ctm = stack.pop() ?? ctm;
      } else if (fn === OPS.transform) {
        ctm = matMul(ctm, args as Mat);
      } else if (fn === OPS.setLineWidth) {
        lineWidth = args[0] as number;
      } else if (fn === OPS.setStrokeRGBColor) {
        // args is a CSS colour string like "#a3a3a3"
        const hex = String(args[0]).replace("#", "");
        if (hex.length === 6) {
          const r = parseInt(hex.slice(0, 2), 16);
          const g = parseInt(hex.slice(2, 4), 16);
          const b = parseInt(hex.slice(4, 6), 16);
          strokeGray = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
        }
      } else if (fn === OPS.constructPath) {
        // args: [ paintOp:number, packedSubpaths: Array<{[i]:number}>, minMax:Float32Array ]
        const packedList = args[1] as Array<Record<number, number>>;
        // effective device-space stroke width for this path
        const scale = Math.hypot(ctm[0], ctm[1]);
        const widthPx = Math.max(0.1, lineWidth * scale);
        for (const packed of packedList) {
          const keys = Object.keys(packed).map(Number).sort((a, b) => a - b);
          const buf = keys.map((k) => packed[k]);
          let j = 0;
          let cur: [number, number] | null = null;
          let start: [number, number] | null = null;
          const pts: [number, number][] = [];
          while (j < buf.length) {
            const cmd = buf[j++];
            if (cmd === 0) {
              // moveTo -> new subpath; flush the current run
              if (pts.length >= 2) rawSegs.push({ p: [...pts], w: widthPx, gray: strokeGray });
              pts.length = 0;
              cur = matApply(ctm, buf[j], buf[j + 1]);
              j += 2;
              start = cur;
              pts.push(cur);
            } else if (cmd === 1) {
              cur = matApply(ctm, buf[j], buf[j + 1]);
              j += 2;
              pts.push(cur);
            } else if (cmd === 2) {
              // bezier: 2 control points + endpoint; take endpoint only
              j += 4;
              cur = matApply(ctm, buf[j], buf[j + 1]);
              j += 2;
              pts.push(cur);
            } else if (cmd === 3) {
              if (start) pts.push(start);
              cur = start;
            } else {
              j++; // unknown token - skip one value defensively
            }
          }
          if (pts.length >= 2) rawSegs.push({ p: [...pts], w: widthPx, gray: strokeGray });
        }
      }
    }

    // Explode polylines to individual segments, normalize to [0,1].
    const segments: NormSegment[] = [];
    for (const { p, w, gray } of rawSegs) {
      for (let k = 0; k + 1 < p.length; k++) {
        const [ax, ay] = p[k];
        const [bx, by] = p[k + 1];
        segments.push({
          x1: ax / widthPt,
          y1: ay / heightPt,
          x2: bx / widthPt,
          y2: by / heightPt,
          widthPx: w,
          gray,
        });
      }
    }

    return { segments, widthPt, heightPt, renderWidthPx, renderHeightPx };
  } finally {
    await doc.destroy();
  }
}

// -----------------------------------------------------------------------
// Text-run clustering
// -----------------------------------------------------------------------
//
// Room labels (and dimension strings, schedule cells, etc.) are drawn as
// many short near-black glyph strokes packed into a compact region. This
// clusters those into candidate text blobs so the pipeline can crop each
// one, OCR it in isolation (far more reliable than reading the whole
// dense sheet at once - the root cause of the "BEDROOM #2" -> "Bedroom 3"
// misread), and use its centroid as a guaranteed-inside flood-fill seed.
// It does NOT try to tell a room label from a dimension string - the
// caller matches a run to a room by proximity to that room's rough
// position, then OCRs to confirm the name.

export type TextRun = {
  /** centroid in normalized page space - sits inside the labelled room. */
  xNorm: number;
  yNorm: number;
  bbox: { x0: number; y0: number; x1: number; y1: number };
  /** number of glyph-scale segments in the cluster. */
  segCount: number;
};

export type TextRunOptions = {
  /** longest segment (fraction of page diag) that counts as a glyph
   *  stroke rather than a wall / leader line. */
  maxGlyphLenFrac?: number;
  /** clusters whose bbox diagonal is outside [min,max] fraction of the
   *  page diagonal are dropped (too small = noise, too big = hatching /
   *  a table). */
  minRunDiagFrac?: number;
  maxRunDiagFrac?: number;
  minSegCount?: number;
  /** cap glyph height (bbox y-extent, page fraction) - room-name labels
   *  are drawn in a larger font than dimension strings / detail tags, so
   *  a floor lets the caller keep only label-sized runs and avoid OCRing
   *  hundreds of dimension clusters. */
  minRunHeightFrac?: number;
  maxRunHeightFrac?: number;
};

export function findTextRuns(segments: NormSegment[], opts: TextRunOptions = {}): TextRun[] {
  const maxGlyphLen = (opts.maxGlyphLenFrac ?? 0.006) * PAGE_DIAG;
  const minDiag = (opts.minRunDiagFrac ?? 0.006) * PAGE_DIAG;
  const maxDiag = (opts.maxRunDiagFrac ?? 0.09) * PAGE_DIAG;
  const minSegCount = opts.minSegCount ?? 12;
  const minHeight = opts.minRunHeightFrac ?? 0;
  const maxHeight = opts.maxRunHeightFrac ?? 1;

  const glyphSegs = segments.filter((s) => {
    if (s.gray > 0.45) return false;
    const len = Math.hypot(s.x2 - s.x1, s.y2 - s.y1);
    return len > 0 && len <= maxGlyphLen;
  });

  // coarse occupancy grid + connected components (8-neighbour so adjacent
  // glyphs in a word link up)
  const G = 600; // cells across the page width
  const cw = G;
  const ch = Math.round(G); // page is landscape but square cells in norm space are fine here
  const occ = new Uint8Array(cw * ch);
  const cellSegs: number[][] = [];
  for (let i = 0; i < cw * ch; i++) cellSegs.push([]);
  const cellOf = (x: number, y: number) => {
    const gx = Math.min(cw - 1, Math.max(0, Math.floor(x * cw)));
    const gy = Math.min(ch - 1, Math.max(0, Math.floor(y * ch)));
    return gy * cw + gx;
  };
  glyphSegs.forEach((s, idx) => {
    const c = cellOf((s.x1 + s.x2) / 2, (s.y1 + s.y2) / 2);
    occ[c] = 1;
    cellSegs[c].push(idx);
  });

  const seen = new Uint8Array(cw * ch);
  const runs: TextRun[] = [];
  const stack: number[] = [];
  for (let c0 = 0; c0 < cw * ch; c0++) {
    if (!occ[c0] || seen[c0]) continue;
    stack.length = 0;
    stack.push(c0);
    seen[c0] = 1;
    let sx = 0;
    let sy = 0;
    let n = 0;
    let x0 = 1;
    let y0 = 1;
    let x1 = 0;
    let y1 = 0;
    while (stack.length) {
      const c = stack.pop()!;
      const gx = c % cw;
      const gy = (c / cw) | 0;
      for (const segIdx of cellSegs[c]) {
        const s = glyphSegs[segIdx];
        const mx = (s.x1 + s.x2) / 2;
        const my = (s.y1 + s.y2) / 2;
        sx += mx;
        sy += my;
        n++;
        x0 = Math.min(x0, s.x1, s.x2);
        y0 = Math.min(y0, s.y1, s.y2);
        x1 = Math.max(x1, s.x1, s.x2);
        y1 = Math.max(y1, s.y1, s.y2);
      }
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = gx + dx;
          const ny = gy + dy;
          if (nx < 0 || ny < 0 || nx >= cw || ny >= ch) continue;
          const nc = ny * cw + nx;
          if (occ[nc] && !seen[nc]) {
            seen[nc] = 1;
            stack.push(nc);
          }
        }
      }
    }
    if (n < minSegCount) continue;
    const diag = Math.hypot(x1 - x0, y1 - y0);
    if (diag < minDiag || diag > maxDiag) continue;
    // a label run is wider than tall (horizontal) or taller than wide
    // (rotated 90deg); use the SHORTER axis as the glyph-height proxy.
    const glyphHeight = Math.min(x1 - x0, y1 - y0);
    if (glyphHeight < minHeight || glyphHeight > maxHeight) continue;
    runs.push({ xNorm: sx / n, yNorm: sy / n, bbox: { x0, y0, x1, y1 }, segCount: n });
  }
  return runs;
}

// -----------------------------------------------------------------------
// Wall isolation
// -----------------------------------------------------------------------

export type WallClassifyOptions = {
  /** stroke greyscale at/above this is treated as non-structural (grey
   *  fixtures, furniture, light hatching) and dropped. Schneider draws
   *  walls pure black and uses ~0.64 grey elsewhere. */
  maxGray?: number;
  /** shortest segment (fraction of page diagonal) kept as a wall. Filters
   *  glyph strokes, dimension ticks, hatch dashes. */
  minLenFrac?: number;
};

const PAGE_DIAG = Math.SQRT2;

// Keep only segments that plausibly belong to the wall network: dark,
// long enough, and axis-aligned OR clearly part of a longer straight run.
// Non-orthogonal walls (angled bays) survive via the collinear-run test.
export function classifyWallSegments(segments: NormSegment[], opts: WallClassifyOptions = {}): NormSegment[] {
  const maxGray = opts.maxGray ?? 0.4;
  const minLen = (opts.minLenFrac ?? 0.012) * PAGE_DIAG;

  const dark = segments.filter((s) => s.gray <= maxGray);

  // Index dark segments by orientation + offset so we can measure how
  // much total collinear length each one participates in.
  const byLine = new Map<string, NormSegment[]>();
  const lineKey = (s: NormSegment) => {
    const dx = s.x2 - s.x1;
    const dy = s.y2 - s.y1;
    const ang = Math.atan2(dy, dx);
    // fold to [0, PI) so a segment and its reverse share a key
    const a = ((ang % Math.PI) + Math.PI) % Math.PI;
    const aBucket = Math.round(a / (Math.PI / 180)); // 1-degree buckets
    // perpendicular distance of the line from origin
    const len = Math.hypot(dx, dy) || 1e-9;
    const nx = -dy / len;
    const ny = dx / len;
    const off = Math.round((s.x1 * nx + s.y1 * ny) / 0.004); // ~0.4% page buckets
    return `${aBucket}:${off}`;
  };
  for (const s of dark) {
    const k = lineKey(s);
    const arr = byLine.get(k);
    if (arr) arr.push(s);
    else byLine.set(k, [s]);
  }

  const kept: NormSegment[] = [];
  for (const s of dark) {
    const len = Math.hypot(s.x2 - s.x1, s.y2 - s.y1);
    const dx = Math.abs(s.x2 - s.x1);
    const dy = Math.abs(s.y2 - s.y1);
    const axisAligned = dx < 0.0025 || dy < 0.0025;
    const collinearTotal = (byLine.get(lineKey(s)) ?? []).reduce(
      (sum, o) => sum + Math.hypot(o.x2 - o.x1, o.y2 - o.y1),
      0,
    );
    if (len >= minLen && (axisAligned || collinearTotal >= minLen * 3)) {
      kept.push(s);
    }
  }
  return kept;
}

// =======================================================================
// Structural-line isolation  (build 4, 2026-08-31)
// =======================================================================
// The flood-fill barrier must contain ONLY lines that bound a room, and
// EVERY line that bounds a room. On a CAD-exported plan sheet that is two
// things, both drawn by convention:
//
//   * structural walls - drawn as a DOUBLE LINE: two parallel faces a
//     wall-thickness apart (~3-16" at 1/4"=1'-0"), co-terminating at the
//     ends. A column-grid line, a dimension / extension / leader line, a
//     title-block rule, a schedule rule - all single strokes - have no
//     co-terminating partner that close, so they fall out for free.
//
//   * open-plan room-division lines - where two labelled rooms meet with
//     no wall (Foyer / Hallway / Living), the boundary is still drawn, as
//     a DASHED line in a lighter ink. Recovered from the dash rhythm and
//     treated as a solid barrier.
//
// Plus two clean-ups with no drawing-specific magic:
//   * drop regularly-spaced parallel "pencils" - the column grid and the
//     dimension ladders are families of 4+ parallels at constant pitch.
//   * clip to the plan viewport - the percentile box of the wall network;
//     title block, schedule and grid bubbles sit outside it.
//
// Diagnosed on Schneider A3.0: see artifact "Which Lines Got Traced".

export type StructureResult = {
  /** walls (both faces) + bridged doorways + recovered division lines,
   *  as NormSegment[] in normalized page space - feed straight to
   *  buildBarrierGrid. */
  barrierSegments: NormSegment[];
  /** wall faces only (debug / overlay). */
  wallSegments: NormSegment[];
  /** recovered dashed room-division lines (debug / overlay). */
  divisionSegments: NormSegment[];
  /** the plan drawing area in normalized page space. */
  viewport: { x0: number; y0: number; x1: number; y1: number };
};

export type StructureOptions = {
  /** stroke grey at/below this is "black ink" = wall / grid / dimension. */
  blackMaxGray?: number;
  /** [min,max] grey for the lighter ink that carries division lines. */
  greyBand?: [number, number];
  /** wall face-to-face separation, fraction of page (normalized). */
  wallSep?: [number, number];
};

// A constant-coord straight run: pos is y for "h", x for "v". All values
// normalized [0,1] page space.
type Run = { axis: "h" | "v"; pos: number; lo: number; hi: number; n: number };

// Merge axis-aligned segments of one ink into maximal collinear runs.
// joinGap only welds a face exported as many collinear pieces - far
// smaller than a doorway.
function mergeCollinearRuns(
  segs: NormSegment[],
  o: { axisTol: number; posBucket: number; joinGap: number; minLen: number },
): Run[] {
  type Mark = { pos: number; lo: number; hi: number };
  const hB = new Map<number, Mark[]>();
  const vB = new Map<number, Mark[]>();
  for (const s of segs) {
    const dx = Math.abs(s.x2 - s.x1);
    const dy = Math.abs(s.y2 - s.y1);
    if (dy <= o.axisTol && dx > dy) {
      const pos = (s.y1 + s.y2) / 2;
      const k = Math.round(pos / o.posBucket);
      (hB.get(k) ?? hB.set(k, []).get(k)!).push({ pos, lo: Math.min(s.x1, s.x2), hi: Math.max(s.x1, s.x2) });
    } else if (dx <= o.axisTol && dy >= dx) {
      const pos = (s.x1 + s.x2) / 2;
      const k = Math.round(pos / o.posBucket);
      (vB.get(k) ?? vB.set(k, []).get(k)!).push({ pos, lo: Math.min(s.y1, s.y2), hi: Math.max(s.y1, s.y2) });
    }
  }
  const out: Run[] = [];
  const flush = (axis: "h" | "v", byBucket: Map<number, Mark[]>) => {
    for (const marks of byBucket.values()) {
      marks.sort((a, b) => a.lo - b.lo);
      let cur: { pos: number; lo: number; hi: number; n: number } | null = null;
      for (const m of marks) {
        if (cur && m.lo <= cur.hi + o.joinGap) {
          cur.hi = Math.max(cur.hi, m.hi);
          cur.pos = (cur.pos * cur.n + m.pos) / (cur.n + 1);
          cur.n++;
        } else {
          if (cur && cur.hi - cur.lo >= o.minLen) out.push({ axis, ...cur });
          cur = { pos: m.pos, lo: m.lo, hi: m.hi, n: 1 };
        }
      }
      if (cur && cur.hi - cur.lo >= o.minLen) out.push({ axis, ...cur });
    }
  };
  flush("h", hB);
  flush("v", vB);
  return out;
}

// A structural wall is a DOUBLE line: keep a run only if it has a
// parallel partner a wall-thickness away sharing most of its length.
// Single strokes - column grid, dimension / extension / leader lines,
// schedule and title-block rules - have no such partner. (Proven on
// Schneider: see artifact "Which Lines Got Traced", diag-wallonly.)
function doubleLineWalls(runs: Run[], sepMin: number, sepMax: number): Run[] {
  const keep = new Set<number>();
  for (const axis of ["h", "v"] as const) {
    const list = runs.map((r, i) => ({ r, i })).filter((x) => x.r.axis === axis);
    for (let p = 0; p < list.length; p++) {
      for (let q = p + 1; q < list.length; q++) {
        const A = list[p].r;
        const B = list[q].r;
        const sep = Math.abs(A.pos - B.pos);
        if (sep < sepMin || sep > sepMax) continue;
        const ov = Math.min(A.hi, B.hi) - Math.max(A.lo, B.lo);
        if (ov <= 0) continue;
        if (ov < 0.5 * Math.min(A.hi - A.lo, B.hi - B.lo)) continue;
        keep.add(list[p].i);
        keep.add(list[q].i);
      }
    }
  }
  return runs.filter((_, i) => keep.has(i));
}

// Drop families of >=4 parallels at near-constant pitch and similar
// extent: the column grid and the dimension ladders.
function dropRegularPencils(runs: Run[], minPitch: number): Run[] {
  const drop = new Set<number>();
  for (const axis of ["h", "v"] as const) {
    const idx = runs.map((r, i) => ({ r, i })).filter((x) => x.r.axis === axis);
    idx.sort((a, z) => a.r.pos - z.r.pos);
    for (let i = 0; i < idx.length; i++) {
      const fam = [idx[i]];
      for (let j = i + 1; j < idx.length; j++) {
        const prev = fam[fam.length - 1].r;
        const gap = idx[j].r.pos - prev.pos;
        if (gap < minPitch) continue;
        if (fam.length === 1) {
          fam.push(idx[j]);
          continue;
        }
        const g0 = fam[1].r.pos - fam[0].r.pos;
        if (Math.abs(gap - g0) <= 0.2 * g0) fam.push(idx[j]);
        else break;
      }
      if (fam.length >= 4) {
        const los = fam.map((r) => r.r.lo);
        const his = fam.map((r) => r.r.hi);
        const spread = Math.max(...los) - Math.min(...los) + (Math.max(...his) - Math.min(...his));
        const meanLen = fam.reduce((s, r) => s + (r.r.hi - r.r.lo), 0) / fam.length;
        if (spread < meanLen) for (const r of fam) drop.add(r.i);
      }
    }
  }
  return runs.filter((_, i) => !drop.has(i));
}

// Bbox of the largest connected component of the wall network. Two runs
// are connected if they are perpendicular and cross (within tol) or
// parallel and overlap. The building shell is one big component; the
// title block, a stray dimension pair, the schedule box are separate.
function largestComponentBBox(runs: Run[], tol: number): StructureResult["viewport"] {
  const n = runs.length;
  if (n === 0) return { x0: 0, y0: 0, x1: 1, y1: 1 };
  const adj: number[][] = Array.from({ length: n }, () => []);
  const touch = (A: Run, B: Run) => {
    if (A.axis === B.axis) {
      return Math.abs(A.pos - B.pos) <= tol && Math.min(A.hi, B.hi) >= Math.max(A.lo, B.lo) - tol;
    }
    const h = A.axis === "h" ? A : B;
    const v = A.axis === "h" ? B : A;
    return (
      v.pos >= h.lo - tol && v.pos <= h.hi + tol && h.pos >= v.lo - tol && h.pos <= v.hi + tol
    );
  };
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++)
      if (touch(runs[i], runs[j])) {
        adj[i].push(j);
        adj[j].push(i);
      }
  const seen = new Uint8Array(n);
  let best: number[] = [];
  for (let i = 0; i < n; i++) {
    if (seen[i]) continue;
    const comp: number[] = [];
    const stack = [i];
    seen[i] = 1;
    while (stack.length) {
      const c = stack.pop()!;
      comp.push(c);
      for (const k of adj[c]) if (!seen[k]) {
        seen[k] = 1;
        stack.push(k);
      }
    }
    if (comp.length > best.length) best = comp;
  }
  let x0 = 1;
  let y0 = 1;
  let x1 = 0;
  let y1 = 0;
  for (const i of best) {
    const r = runs[i];
    const rx0 = r.axis === "h" ? r.lo : r.pos;
    const rx1 = r.axis === "h" ? r.hi : r.pos;
    const ry0 = r.axis === "h" ? r.pos : r.lo;
    const ry1 = r.axis === "h" ? r.pos : r.hi;
    x0 = Math.min(x0, rx0);
    x1 = Math.max(x1, rx1);
    y0 = Math.min(y0, ry0);
    y1 = Math.max(y1, ry1);
  }
  const px = (x1 - x0) * 0.015;
  const py = (y1 - y0) * 0.015;
  return { x0: x0 - px, y0: y0 - py, x1: x1 + px, y1: y1 + py };
}

// Recover dashed room-division lines from the lighter ink: a string of
// >=5 near-equal collinear marks with a regular small gap and tight
// perpendicular spread, at least one end dying into a wall (a fully
// floating run is a ceiling-height-change line, not a room boundary).
function recoverDivisionLines(grey: NormSegment[], wallRuns: Run[], view: StructureResult["viewport"]): Run[] {
  const axisTol = 0.0016;
  type M = { pos: number; lo: number; hi: number; len: number };
  const buckets = new Map<string, M[]>();
  for (const s of grey) {
    const dx = Math.abs(s.x2 - s.x1);
    const dy = Math.abs(s.y2 - s.y1);
    const len = Math.hypot(dx, dy);
    if (len < 0.0009 || len > 0.02) continue;
    let axis: "h" | "v";
    let pos: number;
    let lo: number;
    let hi: number;
    if (dy <= axisTol && dx > dy) {
      axis = "h";
      pos = (s.y1 + s.y2) / 2;
      lo = Math.min(s.x1, s.x2);
      hi = Math.max(s.x1, s.x2);
    } else if (dx <= axisTol && dy >= dx) {
      axis = "v";
      pos = (s.x1 + s.x2) / 2;
      lo = Math.min(s.y1, s.y2);
      hi = Math.max(s.y1, s.y2);
    } else continue;
    const k = `${axis}:${Math.round(pos / 0.0018)}`;
    (buckets.get(k) ?? buckets.set(k, []).get(k)!).push({ pos, lo, hi, len });
  }
  const nearWall = (axis: "h" | "v", linePos: number, end: number) =>
    wallRuns.some(
      (w) => w.axis !== axis && Math.abs(w.pos - end) < 0.02 && linePos >= w.lo - 0.02 && linePos <= w.hi + 0.02,
    );
  const nearEdge = (v: number, a: number, b: number) => Math.abs(v - a) < 0.012 || Math.abs(v - b) < 0.012;

  // first pass: every run that clears the dash-rhythm tests
  const cand: Run[] = [];
  for (const [k, marks] of buckets) {
    if (marks.length < 5) continue;
    const axis = k[0] as "h" | "v";
    marks.sort((a, b) => a.lo - b.lo);
    const spread = Math.max(...marks.map((m) => m.pos)) - Math.min(...marks.map((m) => m.pos));
    if (spread > 0.004) continue; // a 2-D hatch field, not a line
    let regular = 0;
    for (let i = 1; i < marks.length; i++) {
      const g = marks[i].lo - marks[i - 1].hi;
      if (g > 0.0006 && g < 0.012) regular++;
    }
    if (regular < 4) continue;
    const lens = marks.map((m) => m.len).sort((a, b) => a - b);
    const med = lens[lens.length >> 1];
    if (lens.filter((l) => l > med * 0.4 && l < med * 2.4).length / lens.length < 0.6) continue;
    const lo = marks[0].lo;
    const hi = marks[marks.length - 1].hi;
    if (hi - lo < 0.025) continue;
    const pos = marks.reduce((s, m) => s + m.pos, 0) / marks.length;
    cand.push({ axis, pos, lo, hi, n: marks.length });
  }

  // a slab / car-pad / shower-pan outline is a small CLOSED dashed loop:
  // two near-equal parallel edges a short way apart that overlap almost
  // fully. Room-division lines are >~4ft apart or don't fully overlap.
  const isSlabEdge = (r: Run) =>
    cand.some((o) => {
      if (o === r || o.axis !== r.axis) return false;
      const d = Math.abs(o.pos - r.pos);
      if (d < 0.004 || d > 0.1) return false;
      const ov = Math.min(o.hi, r.hi) - Math.max(o.lo, r.lo);
      return ov > 0.85 * (r.hi - r.lo) && ov > 0.85 * (o.hi - o.lo);
    });

  const out: Run[] = [];
  for (const r of cand) {
    if (isSlabEdge(r)) continue;
    const endA = r.axis === "h" ? nearEdge(r.lo, view.x0, view.x1) : nearEdge(r.lo, view.y0, view.y1);
    const endB = r.axis === "h" ? nearEdge(r.hi, view.x0, view.x1) : nearEdge(r.hi, view.y0, view.y1);
    // at least one end must anchor to a wall or the plan edge - a fully
    // floating run is a ceiling-height-change line, not a room boundary.
    if (!nearWall(r.axis, r.pos, r.lo) && !nearWall(r.axis, r.pos, r.hi) && !endA && !endB) continue;
    out.push(r);
  }
  return out;
}

function runToNorm(r: Run): NormSegment {
  return r.axis === "h"
    ? { x1: r.lo, y1: r.pos, x2: r.hi, y2: r.pos, widthPx: 2, gray: 0 }
    : { x1: r.pos, y1: r.lo, x2: r.pos, y2: r.hi, widthPx: 2, gray: 0 };
}

export function isolateStructure(
  parsed: ParsedPage,
  textRuns: TextRun[] = [],
  opts: StructureOptions = {},
): StructureResult {
  const blackMax = opts.blackMaxGray ?? 0.4;
  const [greyLo, greyHi] = opts.greyBand ?? [0.45, 0.9];
  // wall face-to-face separation as a page fraction: ~3" to ~22" at
  // 1/4"=1'-0" on a 36" sheet.
  const [sepMin, sepMax] = opts.wallSep ?? [0.0016, 0.012];

  // text is not structure: drop every stroke whose midpoint sits in a
  // label / dimension-string / schedule / title-block text run. Removes
  // the bulk of glyph geometry that would otherwise band into phantom
  // double-lines.
  const tpad = 0.004;
  const inText = (xn: number, yn: number) =>
    textRuns.some(
      (t) => xn >= t.bbox.x0 - tpad && xn <= t.bbox.x1 + tpad && yn >= t.bbox.y0 - tpad && yn <= t.bbox.y1 + tpad,
    );
  const notText = (s: NormSegment) => !inText((s.x1 + s.x2) / 2, (s.y1 + s.y2) / 2);
  const black = parsed.segments.filter((s) => s.gray <= blackMax && notText(s));
  const grey = parsed.segments.filter((s) => s.gray > greyLo && s.gray < greyHi && notText(s));

  const blackRuns = mergeCollinearRuns(black, { axisTol: 0.0016, posBucket: 0.0016, joinGap: 0.004, minLen: 0.01 });
  let wallRuns = doubleLineWalls(blackRuns, sepMin, sepMax);
  wallRuns = dropRegularPencils(wallRuns, sepMax * 1.6);

  const viewport = largestComponentBBox(wallRuns, 0.006);
  const inView = (r: Run) => {
    const cx = r.axis === "h" ? (r.lo + r.hi) / 2 : r.pos;
    const cy = r.axis === "h" ? r.pos : (r.lo + r.hi) / 2;
    return cx >= viewport.x0 - 0.01 && cx <= viewport.x1 + 0.01 && cy >= viewport.y0 - 0.01 && cy <= viewport.y1 + 0.01;
  };
  wallRuns = wallRuns.filter(inView);

  const divRuns = recoverDivisionLines(grey, wallRuns, viewport).filter(inView);

  // Snap corners shut: a run's centre-line stops ~half a wall-thickness
  // short of the perpendicular run it meets, leaving a 1-2px raster gap
  // the flood leaks through. Extend each end that lands near a
  // perpendicular run up to that run.
  const snap = 0.006;
  const extend = (runsIn: Run[], against: Run[]): Run[] =>
    runsIn.map((r) => {
      let { lo, hi } = r;
      for (const w of against) {
        if (w.axis === r.axis) continue;
        if (w.pos < r.lo - snap || w.pos > r.hi + snap) {
          const dLo = Math.abs(w.pos - r.lo);
          const dHi = Math.abs(w.pos - r.hi);
          if (dLo <= snap && r.pos >= w.lo - snap && r.pos <= w.hi + snap) lo = Math.min(lo, w.pos);
          if (dHi <= snap && r.pos >= w.lo - snap && r.pos <= w.hi + snap) hi = Math.max(hi, w.pos);
        }
      }
      return { ...r, lo, hi };
    });
  const allRuns = [...wallRuns, ...divRuns];
  wallRuns = extend(wallRuns, allRuns);

  const wallSegments = wallRuns.map(runToNorm);
  const divisionSegments = extend(divRuns, allRuns).map(runToNorm);
  const doors = bridgeDoorGaps(wallSegments, 0.006, 0.028);

  return {
    barrierSegments: [...wallSegments, ...divisionSegments, ...doors],
    wallSegments,
    divisionSegments,
    viewport,
  };
}

// -----------------------------------------------------------------------
// Room reconstruction by flood fill
// -----------------------------------------------------------------------

export type ReconstructedRoom = {
  /** closed polygon, [x_norm, y_norm] verts (page space). */
  polygon: [number, number][];
  /** a point guaranteed inside the polygon (pole of inaccessibility) -
   *  what a pin should snap to. */
  pin: [number, number];
  /** filled area as a fraction of the whole page. */
  areaFrac: number;
  /** true if the fill escaped its room (hit the area cap) - do not trust. */
  leaked: boolean;
};

export type ReconstructOptions = {
  /** raster cell size in device px. Smaller = more faithful, slower. */
  cellPx?: number;
  /** wall lines are thickened by this many cells before filling, to close
   *  doorway gaps so a fill doesn't leak room-to-room. */
  wallDilateCells?: number;
  /** a fill covering more than this fraction of the page is treated as
   *  leaked. */
  leakAreaFrac?: number;
  /** connected components smaller than this fraction of the page are
   *  dropped as furniture/fixtures/text before flood fill. */
  componentMinFrac?: number;
};

type Grid = { w: number; h: number; blocked: Uint8Array; cellPx: number; pageW: number; pageH: number };

function dilateMask(mask: Uint8Array, w: number, h: number, cells: number): Uint8Array {
  let cur = mask;
  for (let d = 0; d < cells; d++) {
    const next = cur.slice();
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (!cur[y * w + x]) continue;
        if (x > 0) next[y * w + x - 1] = 1;
        if (x < w - 1) next[y * w + x + 1] = 1;
        if (y > 0) next[(y - 1) * w + x] = 1;
        if (y < h - 1) next[(y + 1) * w + x] = 1;
      }
    }
    cur = next;
  }
  return cur;
}

function erodeMask(mask: Uint8Array, w: number, h: number, cells: number): Uint8Array {
  let cur = mask;
  for (let d = 0; d < cells; d++) {
    const next = cur.slice();
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (!cur[y * w + x]) continue;
        if (
          (x > 0 && !cur[y * w + x - 1]) ||
          (x < w - 1 && !cur[y * w + x + 1]) ||
          (y > 0 && !cur[(y - 1) * w + x]) ||
          (y < h - 1 && !cur[(y + 1) * w + x]) ||
          x === 0 ||
          x === w - 1 ||
          y === 0 ||
          y === h - 1
        ) {
          next[y * w + x] = 0;
        }
      }
    }
    cur = next;
  }
  return cur;
}

// Keep only "wall-like" connected components of a black-pixel mask: the
// wall network is one huge connected component; furniture, fixtures,
// text, and dimension marks are small isolated blobs. Anything smaller
// than minFrac of the total pixel count is dropped.
function keepLargeComponents(mask: Uint8Array, w: number, h: number, minFrac: number): Uint8Array {
  const out = new Uint8Array(w * h);
  const seen = new Uint8Array(w * h);
  const minCount = Math.floor(w * h * minFrac);
  const stackX = new Int32Array(w * h);
  const stackY = new Int32Array(w * h);
  for (let y0 = 0; y0 < h; y0++) {
    for (let x0 = 0; x0 < w; x0++) {
      const i0 = y0 * w + x0;
      if (!mask[i0] || seen[i0]) continue;
      let top = 0;
      stackX[top] = x0;
      stackY[top] = y0;
      top++;
      seen[i0] = 1;
      const cells: number[] = [];
      while (top > 0) {
        top--;
        const x = stackX[top];
        const y = stackY[top];
        cells.push(y * w + x);
        const nb = [
          [x + 1, y],
          [x - 1, y],
          [x, y + 1],
          [x, y - 1],
        ];
        for (const [nx, ny] of nb) {
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const ni = ny * w + nx;
          if (mask[ni] && !seen[ni]) {
            seen[ni] = 1;
            stackX[top] = nx;
            stackY[top] = ny;
            top++;
          }
        }
      }
      if (cells.length >= minCount) {
        for (const c of cells) out[c] = 1;
      }
    }
  }
  return out;
}

// Bridge doorway gaps SURGICALLY, not with a blind morphological close:
// a door is a short break in an otherwise-continuous wall line, so it
// shows up as two near-collinear segment endpoints a door-width apart
// with clear space between them. Emit a synthetic segment spanning only
// that gap. This does not weld parallel room-dividing walls together the
// way a big close radius does.
function bridgeDoorGaps(segs: NormSegment[], gapMinFrac: number, gapMaxFrac: number): NormSegment[] {
  const bridges: NormSegment[] = [];
  // Only axis-aligned segments participate (the overwhelming majority of
  // interior walls); an angled wall's door is rare and can stay a nudge.
  const horiz: NormSegment[] = [];
  const vert: NormSegment[] = [];
  for (const s of segs) {
    const dx = Math.abs(s.x2 - s.x1);
    const dy = Math.abs(s.y2 - s.y1);
    if (dy < 0.0015 && dx > 0.01) horiz.push(s);
    else if (dx < 0.0015 && dy > 0.01) vert.push(s);
  }
  const tryAxis = (list: NormSegment[], axis: "h" | "v") => {
    // group by the shared (constant) coordinate, bucketed
    const groups = new Map<number, { lo: number; hi: number; c: number }[]>();
    for (const s of list) {
      const cst = axis === "h" ? (s.y1 + s.y2) / 2 : (s.x1 + s.x2) / 2;
      const key = Math.round(cst / 0.003);
      const lo = axis === "h" ? Math.min(s.x1, s.x2) : Math.min(s.y1, s.y2);
      const hi = axis === "h" ? Math.max(s.x1, s.x2) : Math.max(s.y1, s.y2);
      const arr = groups.get(key) ?? [];
      arr.push({ lo, hi, c: cst });
      groups.set(key, arr);
    }
    for (const arr of groups.values()) {
      arr.sort((a, b) => a.lo - b.lo);
      for (let i = 0; i + 1 < arr.length; i++) {
        const gap = arr[i + 1].lo - arr[i].hi;
        if (gap >= gapMinFrac && gap <= gapMaxFrac) {
          const c = (arr[i].c + arr[i + 1].c) / 2;
          if (axis === "h") {
            bridges.push({ x1: arr[i].hi, y1: c, x2: arr[i + 1].lo, y2: c, widthPx: 2, gray: 0 });
          } else {
            bridges.push({ x1: c, y1: arr[i].hi, x2: c, y2: arr[i + 1].lo, widthPx: 2, gray: 0 });
          }
        }
      }
    }
  };
  tryAxis(horiz, "h");
  tryAxis(vert, "v");
  return bridges;
}

// Build the flood-fill barrier grid from ALL dark geometry:
//  1. rasterize every dark segment to a black-pixel mask
//  2. keep only large connected components (the wall network) - drops
//     furniture / fixtures / text / dimension marks
//  3. bridge doorway gaps surgically (see bridgeDoorGaps)
//  4. a light morphological close only for 1px hairline breaks
function buildBarrierGrid(
  parsed: ParsedPage,
  darkSegments: NormSegment[],
  cellPx: number,
  closeCells: number,
  componentMinFrac: number,
): Grid {
  const rw = parsed.renderWidthPx;
  const rh = parsed.renderHeightPx;
  const w = Math.max(1, Math.ceil(rw / cellPx));
  const h = Math.max(1, Math.ceil(rh / cellPx));
  const rasterInto = (mask: Uint8Array, list: NormSegment[]) => {
    for (const s of list) {
      const ax = (s.x1 * rw) / cellPx;
      const ay = (s.y1 * rh) / cellPx;
      const bx = (s.x2 * rw) / cellPx;
      const by = (s.y2 * rh) / cellPx;
      const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay)));
      for (let k = 0; k <= steps; k++) {
        const t = k / steps;
        const gx = Math.round(ax + (bx - ax) * t);
        const gy = Math.round(ay + (by - ay) * t);
        if (gx >= 0 && gy >= 0 && gx < w && gy < h) mask[gy * w + gx] = 1;
      }
    }
  };

  const raw = new Uint8Array(w * h);
  rasterInto(raw, darkSegments);
  // componentMinFrac <= 0: caller has already isolated true structural
  // lines (isolateStructure) - keep every barrier pixel, since a room
  // bounded only by a dashed division line is its own small component.
  const network = componentMinFrac > 0 ? keepLargeComponents(raw, w, h, componentMinFrac) : raw;

  // door bridging is measured against the network segments (not raw) so
  // furniture edges can't create phantom "wall gaps"
  const netSegs = darkSegments.filter((s) => {
    const gx = Math.round((((s.x1 + s.x2) / 2) * rw) / cellPx);
    const gy = Math.round((((s.y1 + s.y2) / 2) * rh) / cellPx);
    return gx >= 0 && gy >= 0 && gx < w && gy < h && network[gy * w + gx] === 1;
  });
  const bridges = bridgeDoorGaps(netSegs, 0.006, 0.02);

  const barrier = network.slice();
  rasterInto(barrier, bridges);
  const closed = closeCells > 0 ? erodeMask(dilateMask(barrier, w, h, closeCells), w, h, closeCells) : barrier;
  for (let i = 0; i < w * h; i++) if (barrier[i]) closed[i] = 1;
  return { w, h, blocked: closed, cellPx, pageW: rw, pageH: rh };
}

function nearestOpenCell(grid: Grid, gx: number, gy: number, maxR = 24): [number, number] | null {
  if (gx >= 0 && gy >= 0 && gx < grid.w && gy < grid.h && !grid.blocked[gy * grid.w + gx]) return [gx, gy];
  for (let r = 1; r <= maxR; r++) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const x = gx + dx;
        const y = gy + dy;
        if (x >= 0 && y >= 0 && x < grid.w && y < grid.h && !grid.blocked[y * grid.w + x]) return [x, y];
      }
    }
  }
  return null;
}

function floodFrom(grid: Grid, sx: number, sy: number, leakCells: number): { region: Uint8Array; count: number; leaked: boolean } {
  const { w, h, blocked } = grid;
  const region = new Uint8Array(w * h);
  const qx = new Int32Array(w * h);
  const qy = new Int32Array(w * h);
  let head = 0;
  let tail = 0;
  qx[tail] = sx;
  qy[tail] = sy;
  tail++;
  region[sy * w + sx] = 1;
  let count = 0;
  let leaked = false;
  while (head < tail) {
    const x = qx[head];
    const y = qy[head];
    head++;
    count++;
    if (count > leakCells) {
      leaked = true;
      break;
    }
    const push = (nx: number, ny: number) => {
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) return;
      const idx = ny * w + nx;
      if (region[idx] || blocked[idx]) return;
      region[idx] = 1;
      qx[tail] = nx;
      qy[tail] = ny;
      tail++;
    };
    push(x + 1, y);
    push(x - 1, y);
    push(x, y + 1);
    push(x, y - 1);
  }
  return { region, count, leaked };
}

// Marching-squares contour of a filled region -> a single outer polygon
// (largest ring), simplified. Coordinates returned in normalized page
// space.
function regionToPolygon(region: Uint8Array, grid: Grid): [number, number][] {
  const { w, h, cellPx, pageW, pageH } = grid;
  const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && region[y * w + x] === 1;

  // find a boundary start cell
  let sx = -1;
  let sy = -1;
  for (let y = 0; y < h && sy < 0; y++) {
    for (let x = 0; x < w; x++) {
      if (inside(x, y)) {
        sx = x;
        sy = y;
        break;
      }
    }
  }
  if (sx < 0) return [];

  // Moore-neighbour boundary trace on the cell grid
  const dirs = [
    [1, 0],
    [0, 1],
    [-1, 0],
    [0, -1],
  ];
  const path: [number, number][] = [];
  let cx = sx;
  let cy = sy;
  let dir = 3; // came from "up"
  const maxSteps = w * h * 4;
  let steps = 0;
  do {
    path.push([cx, cy]);
    let found = false;
    for (let i = 0; i < 4; i++) {
      const nd = (dir + 3 + i) % 4; // start turning left
      const nx = cx + dirs[nd][0];
      const ny = cy + dirs[nd][1];
      if (inside(nx, ny)) {
        cx = nx;
        cy = ny;
        dir = nd;
        found = true;
        break;
      }
    }
    if (!found) break;
    steps++;
  } while ((cx !== sx || cy !== sy) && steps < maxSteps);

  // cell coords -> normalized page coords (+0.5 to hit cell centre)
  const norm: [number, number][] = path.map(([x, y]) => [
    ((x + 0.5) * cellPx) / pageW,
    ((y + 0.5) * cellPx) / pageH,
  ]);
  return simplifyPolygon(norm, 0.004);
}

// Ramer-Douglas-Peucker on a closed ring.
function simplifyPolygon(pts: [number, number][], epsilon: number): [number, number][] {
  if (pts.length < 4) return pts;
  const rdp = (a: number, b: number, keep: boolean[]) => {
    let maxD = 0;
    let idx = -1;
    const [ax, ay] = pts[a];
    const [bx, by] = pts[b];
    for (let i = a + 1; i < b; i++) {
      const [px, py] = pts[i];
      const d = pointLineDist(px, py, ax, ay, bx, by);
      if (d > maxD) {
        maxD = d;
        idx = i;
      }
    }
    if (maxD > epsilon && idx > 0) {
      keep[idx] = true;
      rdp(a, idx, keep);
      rdp(idx, b, keep);
    }
  };
  const keep = new Array(pts.length).fill(false);
  keep[0] = true;
  keep[pts.length - 1] = true;
  rdp(0, pts.length - 1, keep);
  return pts.filter((_, i) => keep[i]);
}

function pointLineDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

// Pole of inaccessibility: the interior point furthest from any edge.
// Grid search then refine - good enough for a pin, no external dep.
function poleOfInaccessibility(polygon: [number, number][]): [number, number] {
  if (polygon.length < 3) return polygon[0] ?? [0.5, 0.5];
  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  for (const [x, y] of polygon) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  let best: [number, number] = [(minX + maxX) / 2, (minY + maxY) / 2];
  let bestD = -1;
  const coarse = 40;
  for (let i = 1; i < coarse; i++) {
    for (let j = 1; j < coarse; j++) {
      const x = minX + ((maxX - minX) * i) / coarse;
      const y = minY + ((maxY - minY) * j) / coarse;
      if (!pointInPolygon(x, y, polygon)) continue;
      const d = distToPolygon(x, y, polygon);
      if (d > bestD) {
        bestD = d;
        best = [x, y];
      }
    }
  }
  // one refinement pass around the best coarse point
  const step = Math.max(maxX - minX, maxY - minY) / coarse;
  for (let i = -3; i <= 3; i++) {
    for (let j = -3; j <= 3; j++) {
      const x = best[0] + (i * step) / 3;
      const y = best[1] + (j * step) / 3;
      if (!pointInPolygon(x, y, polygon)) continue;
      const d = distToPolygon(x, y, polygon);
      if (d > bestD) {
        bestD = d;
        best = [x, y];
      }
    }
  }
  return best;
}

function pointInPolygon(x: number, y: number, poly: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function distToPolygon(x: number, y: number, poly: [number, number][]): number {
  let min = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    min = Math.min(min, pointLineDist(x, y, poly[j][0], poly[j][1], poly[i][0], poly[i][1]));
  }
  return min;
}

function polygonArea(poly: [number, number][]): number {
  let a = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    a += (poly[j][0] + poly[i][0]) * (poly[j][1] - poly[i][1]);
  }
  return Math.abs(a) / 2;
}

// -----------------------------------------------------------------------
// Label-driven room discovery (no AI position estimate anywhere)
// -----------------------------------------------------------------------
//
// The reliable primitives: (1) flood fill produces an exact polygon when
// seeded anywhere inside a room, (2) a room's text label is always
// physically inside that room. So: flood a coarse grid of interior seeds
// -> dedupe into distinct enclosed regions -> for each region, collect
// the text runs whose centroid falls inside it -> the caller OCRs those
// crops to get the name. An open-plan region that swallows several rooms
// (kitchen open to the hallway) comes back with multiple in-region label
// runs; the caller splits it by nearest-label.

export type DiscoveredRegion = {
  polygon: [number, number][];
  /** pin for the whole region (pole of inaccessibility). */
  pin: [number, number];
  areaFrac: number;
  /** text runs whose centroid is inside this region - candidate labels. */
  labelRuns: TextRun[];
};

export type DiscoverResult = {
  regions: DiscoveredRegion[];
  /** the barrier grid, so the caller can re-flood a region to split an
   *  open-plan blob (splitRegionByLabels) without rebuilding it. */
  grid: Grid;
  /** plan viewport in normalized page space - anything well outside it
   *  (sheet title, schedule, title block) is not a room. */
  buildingBBox: { x0: number; y0: number; x1: number; y1: number };
  /** the isolated structural lines used to build the barrier. */
  structure: StructureResult;
};

export function discoverRooms(
  parsed: ParsedPage,
  textRuns: TextRun[],
  opts: ReconstructOptions & {
    minRoomAreaFrac?: number;
    maxRoomAreaFrac?: number;
    seedGrid?: number;
    /** pre-computed structural lines; isolateStructure(parsed) if absent. */
    structure?: StructureResult;
  } = {},
): DiscoverResult {
  const cellPx = opts.cellPx ?? 2;
  const closeCells = opts.wallDilateCells ?? 2;
  const componentMinFrac = opts.componentMinFrac ?? 0; // structure is pre-isolated
  const minArea = opts.minRoomAreaFrac ?? 0.0018;
  const maxArea = opts.maxRoomAreaFrac ?? 0.18;
  const structure = opts.structure ?? isolateStructure(parsed, textRuns);
  const grid = buildBarrierGrid(parsed, structure.barrierSegments, cellPx, closeCells, componentMinFrac);
  const total = grid.w * grid.h;
  const leakCells = Math.floor(total * (opts.leakAreaFrac ?? 0.35));

  // Seed inside the plan viewport (isolateStructure's percentile box of
  // the wall network) so a seed in the sheet margin can't flood out.
  const buildingBBox = structure.viewport;
  let bx0 = Math.round((buildingBBox.x0 * parsed.renderWidthPx) / cellPx);
  let by0 = Math.round((buildingBBox.y0 * parsed.renderHeightPx) / cellPx);
  let bx1 = Math.round((buildingBBox.x1 * parsed.renderWidthPx) / cellPx);
  let by1 = Math.round((buildingBBox.y1 * parsed.renderHeightPx) / cellPx);

  const inset = Math.round(Math.min(bx1 - bx0, by1 - by0) * 0.02);
  bx0 += inset;
  by0 += inset;
  bx1 -= inset;
  by1 -= inset;

  const claimed = new Uint8Array(total);
  const N = opts.seedGrid ?? 70;
  const raw: DiscoveredRegion[] = [];

  for (let iy = 0; iy <= N; iy++) {
    for (let ix = 0; ix <= N; ix++) {
      const gx = Math.round(bx0 + ((bx1 - bx0) * ix) / N);
      const gy = Math.round(by0 + ((by1 - by0) * iy) / N);
      if (gx < 0 || gy < 0 || gx >= grid.w || gy >= grid.h) continue;
      const idx = gy * grid.w + gx;
      if (grid.blocked[idx] || claimed[idx]) continue;
      const { region, count, leaked } = floodFrom(grid, gx, gy, leakCells);
      for (let i = 0; i < total; i++) if (region[i]) claimed[i] = 1;
      if (leaked) continue;
      const areaFrac = count / total;
      if (areaFrac < minArea || areaFrac > maxArea) continue;
      const polygon = regionToPolygon(region, grid);
      if (polygon.length < 3) continue;
      const polyAreaFrac = polygonArea(polygon);
      if (polyAreaFrac > 0.15) continue; // no single room is >15% of a sheet
      // reject a region that leaked well outside the building footprint
      // (e.g. flooded through a wall gap into the sheet margin and picked
      // up the sheet-title text)
      const outMargin = 0.03;
      const leakedOutside = polygon.some(
        ([px, py]) =>
          px < buildingBBox.x0 - outMargin ||
          px > buildingBBox.x1 + outMargin ||
          py < buildingBBox.y0 - outMargin ||
          py > buildingBBox.y1 + outMargin,
      );
      if (leakedOutside) continue;
      const pin = poleOfInaccessibility(polygon);
      // label runs inside the polygon OR just outside it (a room name
      // often sits right against a wall or in a doorway).
      const labelRuns = textRuns.filter(
        (t) => pointInPolygon(t.xNorm, t.yNorm, polygon) || distToPolygon(t.xNorm, t.yNorm, polygon) < 0.012,
      );
      // Every real room on a plan sheet carries a text label. A region
      // with none is exterior slop the wall net didn't close (roof
      // overhang, the dimension-string margin) or the far side of a
      // slab-outline line - not a room.
      if (labelRuns.length === 0) continue;
      raw.push({ polygon, pin, areaFrac: polyAreaFrac, labelRuns });
    }
  }

  // Drop "leaked superset" regions: a larger region that swallows the
  // pins of >=2 smaller kept regions is an open-plan merge - the smaller
  // clean regions win, the superset is only useful for labels that never
  // got their own region (handled by the caller via a nearest-label
  // split), so it is dropped here and the caller works from `raw` minus
  // these.
  raw.sort((a, b) => a.areaFrac - b.areaFrac);
  const kept: DiscoveredRegion[] = [];
  for (const r of raw) {
    const contained = kept.filter((k) => pointInPolygon(k.pin[0], k.pin[1], r.polygon)).length;
    if (contained >= 2) continue;
    kept.push(r);
  }
  return { regions: kept, grid, buildingBBox, structure };
}

// Split one open-plan region (kitchen + hallway + foyer + ... connected
// with no walls between) into a sub-polygon per label: re-flood the
// region from `regionPin`, then assign every filled cell to its nearest
// label point (Voronoi), and contour each partition. Each label still
// ends up with a pin at its own position and a routing polygon that is a
// real slice of the open space.
export type LabelPoint = { key: string; xNorm: number; yNorm: number };

export function splitRegionByLabels(
  grid: Grid,
  regionPin: [number, number],
  labels: LabelPoint[],
): Map<string, ReconstructedRoom> {
  const out = new Map<string, ReconstructedRoom>();
  if (labels.length === 0) return out;

  const { w, h, blocked, cellPx, pageW, pageH } = grid;
  const total = w * h;
  const sx = Math.round((regionPin[0] * pageW) / cellPx);
  const sy = Math.round((regionPin[1] * pageH) / cellPx);
  const start = nearestOpenCell(grid, sx, sy);
  if (!start) return out;

  // flood the whole region
  const inRegion = new Uint8Array(total);
  {
    const qx = new Int32Array(total);
    const qy = new Int32Array(total);
    let head = 0;
    let tail = 0;
    qx[tail] = start[0];
    qy[tail] = start[1];
    tail++;
    inRegion[start[1] * w + start[0]] = 1;
    while (head < tail) {
      const x = qx[head];
      const y = qy[head];
      head++;
      const nb = [
        [x + 1, y],
        [x - 1, y],
        [x, y + 1],
        [x, y - 1],
      ];
      for (const [nx, ny] of nb) {
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const idx = ny * w + nx;
        if (inRegion[idx] || blocked[idx]) continue;
        inRegion[idx] = 1;
        qx[tail] = nx;
        qy[tail] = ny;
        tail++;
      }
    }
  }

  // assign each region cell to the nearest label point
  const labelCellX = labels.map((l) => (l.xNorm * pageW) / cellPx);
  const labelCellY = labels.map((l) => (l.yNorm * pageH) / cellPx);
  const assign = new Int16Array(total).fill(-1);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      if (!inRegion[idx]) continue;
      let best = -1;
      let bestD = Infinity;
      for (let li = 0; li < labels.length; li++) {
        const d = (x - labelCellX[li]) ** 2 + (y - labelCellY[li]) ** 2;
        if (d < bestD) {
          bestD = d;
          best = li;
        }
      }
      assign[idx] = best;
    }
  }

  for (let li = 0; li < labels.length; li++) {
    const partition = new Uint8Array(total);
    let count = 0;
    for (let i = 0; i < total; i++) {
      if (assign[i] === li) {
        partition[i] = 1;
        count++;
      }
    }
    if (count === 0) continue;
    const polygon = regionToPolygon(partition, grid);
    if (polygon.length < 3) continue;
    out.set(labels[li].key, {
      polygon,
      pin: poleOfInaccessibility(polygon),
      areaFrac: polygonArea(polygon),
      leaked: false,
    });
  }
  return out;
}

export function reconstructRooms(
  parsed: ParsedPage,
  darkSegments: NormSegment[],
  seeds: { key: string; xNorm: number; yNorm: number }[],
  opts: ReconstructOptions = {},
): Map<string, ReconstructedRoom> {
  const cellPx = opts.cellPx ?? 3;
  const closeCells = opts.wallDilateCells ?? 5;
  const leakAreaFrac = opts.leakAreaFrac ?? 0.28;
  const componentMinFrac = opts.componentMinFrac ?? 0.004;

  const grid = buildBarrierGrid(parsed, darkSegments, cellPx, closeCells, componentMinFrac);
  const leakCells = Math.floor(grid.w * grid.h * leakAreaFrac);
  const totalCells = grid.w * grid.h;

  const out = new Map<string, ReconstructedRoom>();
  for (const seed of seeds) {
    const gx0 = Math.round((seed.xNorm * parsed.renderWidthPx) / cellPx);
    const gy0 = Math.round((seed.yNorm * parsed.renderHeightPx) / cellPx);
    const open = nearestOpenCell(grid, gx0, gy0);
    if (!open) continue;
    const { region, count, leaked } = floodFrom(grid, open[0], open[1], leakCells);
    const areaFrac = count / totalCells;
    const polygon = leaked ? [] : regionToPolygon(region, grid);
    const pin =
      polygon.length >= 3
        ? poleOfInaccessibility(polygon)
        : ([open[0] * cellPx / parsed.renderWidthPx, open[1] * cellPx / parsed.renderHeightPx] as [number, number]);
    out.set(seed.key, {
      polygon,
      pin,
      areaFrac: polygon.length >= 3 ? polygonArea(polygon) : areaFrac,
      leaked,
    });
  }
  return out;
}
