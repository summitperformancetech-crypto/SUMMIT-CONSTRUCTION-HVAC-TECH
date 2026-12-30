// Raster, fill-tone-based room geometry - a second, independent geometry
// method alongside lib/pdfRoomGeometry.ts's vector-stroke approach.
//
// Root cause this replaces (see docs/extraction-benchmark-results.md and
// the 2026-12-27 "FIX-ROOM-TAKEOFF" workstream for the full history):
// lib/pdfRoomGeometry.ts infers walls from pairs of parallel STROKE
// lines a plausible distance apart. On a real sheet (Schneider A3.0)
// walls are drawn as solid GRAY FILL, not a stroke pair - confirmed
// directly, not assumed: rendering the real page to a 96dpi raster and
// finding the mid-gray tone with the most "solid" (survives a 3x3
// binary opening) coverage lands exactly on the real wall lines, with
// zero false coverage on fixtures, dimension strings, or the title
// block (visually verified against the real sheet before any of this
// was built). Every length constant here is in real FEET, converted
// using the caller's own confirmed px-per-foot - never a raw pixel or
// page-fraction constant, so this works at any print scale/resolution,
// not just this one sheet's.
//
// Ported from a working Python reference tracer (`takeoff_reference.py`,
// supplied by the user, verified it PASSes against hand-measured golden
// data for this real sheet before any TS code was written) - the
// algorithm is the same; this is a direct line-for-line port into
// typed arrays, not a reinterpretation.

export type Grayscale = { data: Uint8Array; width: number; height: number };

// --- small bitmap helpers (Uint8Array as a packed boolean grid) ------

function erode3x3(mask: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const idx = y * w + x;
      if (!mask[idx]) continue;
      let all = true;
      for (let dy = -1; dy <= 1 && all; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (!mask[idx + dy * w + dx]) {
            all = false;
            break;
          }
        }
      }
      if (all) out[idx] = 1;
    }
  }
  return out;
}

function dilate3x3(mask: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      let any = false;
      for (let dy = -1; dy <= 1 && !any; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const ny = y + dy;
          const nx = x + dx;
          if (ny < 0 || ny >= h || nx < 0 || nx >= w) continue;
          if (mask[ny * w + nx]) {
            any = true;
            break;
          }
        }
      }
      if (any) out[idx] = 1;
    }
  }
  return out;
}

function binaryOpen3x3(mask: Uint8Array, w: number, h: number): Uint8Array {
  return dilate3x3(erode3x3(mask, w, h), w, h);
}

// Connected-component labeling. Returns a label per pixel (0 =
// background) and the count of components. `connectivity` defaults to
// 8 (matches scipy's `ndi.label(mask, box3)` calls in the reference);
// pass 4 to match scipy's *default* `ndi.label(mask)` (no structure arg
// = 4-connected / cross-shaped in 2D) - the reference uses both, so
// callers must match whichever the reference used at that call site,
// not assume one connectivity everywhere.
function labelComponents(mask: Uint8Array, w: number, h: number, connectivity: 4 | 8 = 8): { labels: Int32Array; count: number } {
  const labels = new Int32Array(w * h);
  let next = 0;
  const stackX = new Int32Array(w * h);
  const stackY = new Int32Array(w * h);
  const DX4 = [1, -1, 0, 0];
  const DY4 = [0, 0, 1, -1];
  for (let y0 = 0; y0 < h; y0++) {
    for (let x0 = 0; x0 < w; x0++) {
      const i0 = y0 * w + x0;
      if (!mask[i0] || labels[i0]) continue;
      next++;
      let top = 0;
      stackX[top] = x0;
      stackY[top] = y0;
      top++;
      labels[i0] = next;
      while (top > 0) {
        top--;
        const x = stackX[top];
        const y = stackY[top];
        if (connectivity === 8) {
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              if (dx === 0 && dy === 0) continue;
              const nx = x + dx;
              const ny = y + dy;
              if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
              const ni = ny * w + nx;
              if (mask[ni] && !labels[ni]) {
                labels[ni] = next;
                stackX[top] = nx;
                stackY[top] = ny;
                top++;
              }
            }
          }
        } else {
          for (let k = 0; k < 4; k++) {
            const nx = x + DX4[k];
            const ny = y + DY4[k];
            if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
            const ni = ny * w + nx;
            if (mask[ni] && !labels[ni]) {
              labels[ni] = next;
              stackX[top] = nx;
              stackY[top] = ny;
              top++;
            }
          }
        }
      }
    }
  }
  return { labels, count: next };
}

// --- 1. wall tone: the mid-gray with the most solid (3x3-opened) coverage ---

export type WallToneResult = { tone: number; solidMask: Uint8Array };

export function findWallTone(gray: Grayscale): WallToneResult {
  const { data, width: w, height: h } = gray;
  const hist = new Array(256).fill(0);
  for (let i = 0; i < data.length; i++) hist[data[i]]++;

  let bestTone = -1;
  let bestCount = -1;
  let bestMask: Uint8Array | null = null;
  // Cap at 190 so pale pastel room floor tints (200..235) on colored architectural
  // plans are never mistaken for mid-gray wall fills.
  for (let t = 60; t <= 190; t++) {
    if (hist[t] <= 2000) continue;
    const raw = new Uint8Array(w * h);
    for (let i = 0; i < data.length; i++) if (Math.abs(data[i] - t) <= 2) raw[i] = 1;
    const opened = binaryOpen3x3(raw, w, h);
    let count = 0;
    for (let i = 0; i < opened.length; i++) count += opened[i];
    if (count > bestCount) {
      bestCount = count;
      bestTone = t;
      bestMask = opened;
    }
  }
  if (bestTone < 0 || !bestMask) {
    throw new Error("No solid wall-fill tone found on this sheet - this raster method needs a different signal here");
  }
  return { tone: bestTone, solidMask: bestMask };
}

// --- 2. drop specks/columns, keep only the main building cluster ----

export function extractWallMask(core: Uint8Array, w: number, h: number, pxPerFt: number): Uint8Array {
  const { labels, count } = labelComponents(core, w, h);
  // bounding box per label
  const minX = new Int32Array(count + 1).fill(w);
  const maxX = new Int32Array(count + 1).fill(-1);
  const minY = new Int32Array(count + 1).fill(h);
  const maxY = new Int32Array(count + 1).fill(-1);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const l = labels[y * w + x];
      if (!l) continue;
      if (x < minX[l]) minX[l] = x;
      if (x > maxX[l]) maxX[l] = x;
      if (y < minY[l]) minY[l] = y;
      if (y > maxY[l]) maxY[l] = y;
    }
  }
  const keep = new Uint8Array(count + 1);
  for (let l = 1; l <= count; l++) {
    if (maxX[l] < 0) continue;
    const bw = maxX[l] - minX[l] + 1;
    const bh = maxY[l] - minY[l] + 1;
    const longest = Math.max(bw, bh);
    const tooShort = longest < 0.45 * pxPerFt;
    const tooSquareAndSmall = longest < 0.6 * pxPerFt && Math.abs(bh - bw) < 3;
    keep[l] = tooShort || tooSquareAndSmall ? 0 : 1;
  }
  const filtered = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) if (labels[i] && keep[labels[i]]) filtered[i] = 1;

  const wallRaw = dilate3x3(filtered, w, h); // out to the wall's black outline

  // keep only the building: the largest cluster after bridging ~8ft gaps
  const bridgeRadius = Math.max(1, Math.round(4 * pxPerFt)); // half of an 8ft window, each side
  const near = maxFilter(wallRaw, w, h, bridgeRadius);
  const { labels: nearLabels, count: nearCount } = labelComponents(near, w, h, 4); // reference's ndi.label(near) takes no structure arg = 4-connected
  if (nearCount <= 1) return wallRaw;
  const sums = new Float64Array(nearCount + 1);
  for (let i = 0; i < w * h; i++) {
    if (!wallRaw[i]) continue;
    const l = nearLabels[i];
    if (l) sums[l]++;
  }
  let bestLabel = 1;
  let bestSum = -1;
  for (let l = 1; l <= nearCount; l++) {
    if (sums[l] > bestSum) {
      bestSum = sums[l];
      bestLabel = l;
    }
  }
  const out = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) if (wallRaw[i] && nearLabels[i] === bestLabel) out[i] = 1;
  return out;
}

// max filter with a (2r+1)x(2r+1) window - true if ANY pixel in the
// window is set. Used only to decide which raw wall pieces belong to
// "the same building" (bridging real gaps up to ~8ft), never to modify
// the wall mask that rooms are actually traced against.
function maxFilter(mask: Uint8Array, w: number, h: number, r: number): Uint8Array {
  // separable: horizontal pass then vertical pass
  const horiz = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    // simple approach: for each x, scan the window - acceptable here since
    // this runs once per sheet, not per OCR call, and r is a few hundred px.
    for (let x = 0; x < w; x++) {
      let found = false;
      const lo = Math.max(0, x - r);
      const hi = Math.min(w - 1, x + r);
      for (let xx = lo; xx <= hi; xx++) {
        if (mask[y * w + xx]) {
          found = true;
          break;
        }
      }
      horiz[y * w + x] = found ? 1 : 0;
    }
  }
  const out = new Uint8Array(w * h);
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      let found = false;
      const lo = Math.max(0, y - r);
      const hi = Math.min(h - 1, y + r);
      for (let yy = lo; yy <= hi; yy++) {
        if (horiz[yy * w + x]) {
          found = true;
          break;
        }
      }
      out[y * w + x] = found ? 1 : 0;
    }
  }
  return out;
}

export type OpeningEvidence = "header" | "glass line" | "header/window" | "window/door line" | "door leaf" | "stair edge";

// Is a 45-degree door leaf hinged at either end of the opening? Ported
// directly from takeoff_reference.py's leaf(): scans short diagonal
// rays from both ends of the gap, both swing directions, a small band
// of vertical offsets - "found" if any ray is mostly dark pixels.
function leafEvidence(dark: Uint8Array, w: number, h: number, y0: number, y1: number, p: number, q: number): boolean {
  const n = Math.floor((q - p) * 0.6);
  let best = 0;
  for (const [ex, sx] of [
    [p, 1],
    [q, -1],
  ] as const) {
    for (const sy of [1, -1] as const) {
      for (let oy = y0 - 6; oy <= y1 + 6; oy++) {
        for (let ox = -6; ox <= 6; ox += 2) {
          const t: number[] = [];
          for (let k = 4; k < n; k++) t.push(k);
          if (t.length === 0) continue;
          const yy = t.map((k) => oy + sy * k);
          const xx = t.map((k) => ex + ox + sx * k);
          if (Math.min(...yy) < 0 || Math.max(...yy) >= h || Math.min(...xx) < 0 || Math.max(...xx) >= w) continue;
          for (const fr of [1, 0.5]) {
            const z = Math.max(1, Math.floor(t.length * fr));
            let sum = 0;
            for (let i = 0; i < z; i++) sum += dark[yy[i] * w + xx[i]];
            const mean = sum / z;
            if (mean > best) best = mean;
          }
        }
      }
    }
  }
  return best > 0.8;
}

export type CloseOpeningsResult = { barrier: Uint8Array; openings: OpeningEvidence[] };

// 3. From every free wall end, shoot along the wall's own line to the
// next wall. Close the opening only when the drawing shows real
// evidence in it (a dashed header, door/window glass lines, or a door
// leaf) - never a blanket "close any gap under X".
export function closeOpenings(wall: Uint8Array, dash: Uint8Array, dark: Uint8Array, w: number, h: number, pxPerFt: number): CloseOpeningsResult {
  const barrier = wall.slice();
  const openings: OpeningEvidence[] = [];

  for (const ax of [0, 1] as const) {
    const W = ax === 0 ? w : h;
    const H = ax === 0 ? h : w;
    const at = (arr: Uint8Array, row: number, col: number) => (ax === 0 ? arr[row * w + col] : arr[col * w + row]);
    const setAt = (arr: Uint8Array, row: number, col: number, v: number) => {
      if (ax === 0) arr[row * w + col] = v;
      else arr[col * w + row] = v;
    };
    const anyInBand = (arr: Uint8Array, rowLo: number, rowHi: number, col: number): boolean => {
      for (let r = Math.max(0, rowLo); r < Math.min(H, rowHi); r++) if (at(arr, r, col)) return true;
      return false;
    };
    const anyInRow = (arr: Uint8Array, row: number, colLo: number, colHi: number): boolean => {
      if (row < 0 || row >= H) return false;
      for (let c = Math.max(0, colLo); c < Math.min(W, colHi); c++) if (at(arr, row, c)) return true;
      return false;
    };

    // runs = connected components of a 1-row-tall, 0.55ft-wide binary
    // opening of `wall` along this axis - isolates wall segments that
    // run ALONG this axis (thin cross-axis slivers don't survive).
    const minRunLen = Math.max(1, Math.round(0.55 * pxPerFt));
    const openedAlongAxis = new Uint8Array(W * H);
    for (let row = 0; row < H; row++) {
      let runStart = -1;
      for (let col = 0; col <= W; col++) {
        const set = col < W && at(wall, row, col) === 1;
        if (set && runStart < 0) runStart = col;
        if (!set && runStart >= 0) {
          if (col - runStart >= minRunLen) for (let c = runStart; c < col; c++) setAt(openedAlongAxis, row, c, 1);
          runStart = -1;
        }
      }
    }
    const { labels: runLabels, count: runCount } = labelComponents(
      ax === 0 ? openedAlongAxis : transpose(openedAlongAxis, w, h),
      ax === 0 ? w : h,
      ax === 0 ? h : w,
      4, // reference's ndi.label(opened) takes no structure arg = 4-connected
    );
    // bounding boxes in (row, col) space for this axis
    const rowLo = new Int32Array(runCount + 1).fill(H);
    const rowHi = new Int32Array(runCount + 1).fill(-1);
    const colLo = new Int32Array(runCount + 1).fill(W);
    const colHi = new Int32Array(runCount + 1).fill(-1);
    for (let row = 0; row < H; row++) {
      for (let col = 0; col < W; col++) {
        // runLabels is indexed in this axis's own (local) frame, stride W -
        // NOT the original image width w. Using `w` here (or swapping
        // row/col) silently scrambled every vertical-wall run's bounding
        // box for ax=1, so that whole pass found zero real candidates.
        const l = runLabels[row * W + col];
        if (!l) continue;
        if (row < rowLo[l]) rowLo[l] = row;
        if (row + 1 > rowHi[l]) rowHi[l] = row + 1;
        if (col < colLo[l]) colLo[l] = col;
        if (col + 1 > colHi[l]) colHi[l] = col + 1;
      }
    }

    for (let l = 1; l <= runCount; l++) {
      if (colHi[l] < 0) continue;
      const y0 = rowLo[l];
      const y1 = rowHi[l];
      const a = colLo[l];
      const b = colHi[l];
      if (y1 - y0 > 0.75 * pxPerFt) continue; // too thick to be a normal wall cross-section

      for (const d of [1, -1] as const) {
        const x = d === 1 ? b : a - 1;
        if (anyInBand(wall, y0 + 2, y1 - 2, x + d * 2)) continue; // continues - not a free end
        const e = x - d * 4;
        const corner = anyInRow(wall, y0 - 5, e, e + 1) || anyInRow(wall, y1 + 4, e, e + 1);
        let k = x;
        while (k > 0 && k < W - 1 && Math.abs(k - x) <= 20 * pxPerFt && !anyInBand(wall, y0 + 2, y1 - 2, k)) k += d;
        const ft = Math.abs(k - x) / pxPerFt;
        if (ft > 20 || k === 0 || k === W - 1) continue;
        const p = Math.min(x, k);
        const q = Math.max(x, k);
        if (q <= p) continue;

        let hdrCols = 0;
        for (let c = p; c < q; c++) if (anyInBand(dash, y0 - 3, y1 + 3, c)) hdrCols++;
        const hdr = hdrCols / (q - p);

        // lines/part test for a dark band spanning the GAP'S WIDTH (a glass
        // pane or header line runs parallel to the wall, across p..q) - so
        // each must reduce across columns per row, never per column down
        // rows (that tests for a vertical tick mark instead and was the
        // actual bug here: it matched takeoff_reference.py's F[...].mean(1)
        // transposed, silently failing to find real glass/header evidence
        // and leaving true openings unclosed).
        let lines = 0;
        for (let r = Math.max(0, y0 - 1); r < Math.min(H, y1 + 1); r++) {
          let sum = 0;
          for (let c = p; c < q; c++) sum += at(dark, r, c);
          const mean = q > p ? sum / (q - p) : 0;
          if (mean > 0.8) lines++;
        }

        let part = 0;
        for (let r = Math.max(0, y0 - 3); r < Math.min(H, y1 + 3); r++) {
          let sum = 0;
          for (let c = p; c < q; c++) sum += at(dark, r, c);
          const mean = q > p ? sum / (q - p) : 0;
          if (mean > part) part = mean;
        }

        let why: OpeningEvidence | null = null;
        if (corner) {
          if (hdr > 0.45 && hdr < 0.9 && lines === 0 && !(part > 0.3 && part < 0.7)) why = "header";
          else if (lines >= 2) why = "glass line";
        } else {
          if (hdr > 0.45) why = "header/window";
          else if (lines >= 2 || (lines >= 1 && ft > 2)) why = "window/door line";
          else if (ft <= 6.6) {
            const darkOriented = ax === 0 ? dark : transpose(dark, w, h);
            if (leafEvidence(darkOriented, W, H, y0, y1, p, q)) why = "door leaf";
          }
        }
        // A stair flight is a run of evenly spaced treads. Closing the
        // gap at the top or bottom of the flight splits the stair from
        // the hall without inventing a wall where none is drawn. Same
        // spacing rule as lib/vectorWallGeometry.ts's isStairEdge.
        if (!why && stairEdgeEvidence(dark, ax, w, h, y0, y1, p, q, pxPerFt)) why = "stair edge";

        if (why) {
          for (let row = y0; row < y1; row++) for (let col = p; col <= q; col++) setAt(barrier, row, col, 1);
          openings.push(why);
        }
      }
    }
  }

  return { barrier, openings };
}

function transpose(arr: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[x * h + y] = arr[y * w + x];
  return out;
}

// Evenly spaced tread lines covering the gap, on one side of the wall
// run. Spacing 0.7-1.1 ft matches a real stair; closer spacing is
// decking or cabinetry and is rejected. Needs >=3 treads.
function stairEdgeEvidence(
  dark: Uint8Array,
  ax: 0 | 1,
  w: number,
  h: number,
  y0: number,
  y1: number,
  p: number,
  q: number,
  pxPerFt: number,
): boolean {
  const W = ax === 0 ? w : h;
  const H = ax === 0 ? h : w;
  const at = (row: number, col: number) => (ax === 0 ? dark[row * w + col] : dark[col * w + row]);
  const minSpacing = 0.7 * pxPerFt;
  const maxSpacing = 1.1 * pxPerFt;
  const firstReach = 1.5 * pxPerFt;
  const reach = firstReach + maxSpacing * 3;
  const treadRows: number[] = [];
  const rowLo = Math.max(0, Math.floor(y0 - reach));
  const rowHi = Math.min(H - 1, Math.ceil(y1 + reach));
  for (let row = rowLo; row <= rowHi; row++) {
    if (row >= y0 && row < y1) continue;
    let sum = 0;
    for (let c = p; c < q; c++) sum += at(row, c);
    if (q > p && sum / (q - p) >= 0.8) treadRows.push(row);
  }
  for (const side of [-1, 1] as const) {
    const distances = treadRows
      .filter((row) => (side === 1 ? row >= y1 : row < y0))
      .map((row) => (side === 1 ? row - y1 : y0 - 1 - row))
      .sort((a, b) => a - b);
    if (distances.length < 3 || distances[0] > firstReach) continue;
    const spacing = distances[1] - distances[0];
    if (spacing < minSpacing || spacing > maxSpacing) continue;
    let treadCount = 2;
    for (let i = 2; i < distances.length && Math.abs(distances[i] - distances[i - 1] - spacing) <= 0.1 * pxPerFt; i++) treadCount++;
    if (treadCount >= 3) return true;
  }
  void W;
  return false;
}

export type TracedRegion = { label: number; pixelCount: number; minX: number; minY: number; maxX: number; maxY: number };

// 4. Rooms = enclosed regions, traced directly to wall faces (the
// barrier mask itself). No dilation, no simplification here - callers
// needing a polygon trace the region's own boundary separately.
export function traceRegions(barrier: Uint8Array, w: number, h: number): { labels: Int32Array; regions: TracedRegion[]; outsideLabel: number } {
  const notBarrier = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) notBarrier[i] = barrier[i] ? 0 : 1;
  const { labels, count } = labelComponents(notBarrier, w, h, 4); // reference's ndi.label(~barrier) takes no structure arg = 4-connected
  const outsideLabel = labels[0]; // top-left corner pixel is always outside the building

  const pixelCount = new Int32Array(count + 1);
  const minX = new Int32Array(count + 1).fill(w);
  const maxX = new Int32Array(count + 1).fill(-1);
  const minY = new Int32Array(count + 1).fill(h);
  const maxY = new Int32Array(count + 1).fill(-1);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const l = labels[y * w + x];
      if (!l) continue;
      pixelCount[l]++;
      if (x < minX[l]) minX[l] = x;
      if (x > maxX[l]) maxX[l] = x;
      if (y < minY[l]) minY[l] = y;
      if (y > maxY[l]) maxY[l] = y;
    }
  }
  const regions: TracedRegion[] = [];
  for (let l = 1; l <= count; l++) {
    if (maxX[l] < 0) continue;
    regions.push({ label: l, pixelCount: pixelCount[l], minX: minX[l], minY: minY[l], maxX: maxX[l], maxY: maxY[l] });
  }
  return { labels, regions, outsideLabel };
}

// Build-order step 5's minimum real-room size: smaller than this is
// digitization noise (a stray sliver between two near-coincident wall
// faces), not a room - but AT or ABOVE it, an unnamed region must be
// surfaced for human review, never silently dropped (see
// flagUnmatchedRegions below).
export const MIN_ROOM_SQFT = 6;

// Every traced region that isn't the outside label, is big enough to
// plausibly be a real room (>=MIN_ROOM_SQFT), and that the caller's own
// name-matching pass (build-order step 6, OCR against the printed
// names) couldn't assign a name to. This is the "don't drop silently"
// half of step 5 - the caller surfaces these to a human rather than
// quietly omitting them from the room list.
//
// Porches are traced separately by closePorchSlabEdges (slab-edge lines,
// not walls). An unnamed porch region still surfaces here if labeling
// did not match it.
export function flagUnmatchedRegions(regions: TracedRegion[], outsideLabel: number, matchedLabels: ReadonlySet<number>, pxPerFt: number): TracedRegion[] {
  return regions.filter((r) => r.label !== outsideLabel && !matchedLabels.has(r.label) && r.pixelCount / pxPerFt / pxPerFt >= MIN_ROOM_SQFT);
}

// A porch is a usable outdoor floor, not a dimension band. 2.5 ft is
// below any real porch depth and above the 1.1-1.5 ft strips that
// dimension lines and witness ticks close against a wall.
export const MIN_PORCH_DEPTH_FT = 2.5;
export const MAX_PORCH_ASPECT = 8;
export const MIN_PORCH_WALL_ABUT_FT = 3;

function runLengthAt(dark: Uint8Array, w: number, h: number, x: number, y: number, axis: "h" | "v"): number {
  let n = 1;
  if (axis === "h") {
    for (let xx = x - 1; xx >= 0 && dark[y * w + xx]; xx--) n++;
    for (let xx = x + 1; xx < w && dark[y * w + xx]; xx++) n++;
  } else {
    for (let yy = y - 1; yy >= 0 && dark[yy * w + x]; yy--) n++;
    for (let yy = y + 1; yy < h && dark[yy * w + x]; yy++) n++;
  }
  return n;
}

function hasDiagonalTick(dark: Uint8Array, w: number, h: number, x: number, y: number, reach: number, minLong: number): boolean {
  // A slab corner also has diagonal neighbours (the two legs meet). That
  // is not a tick: both legs are long runs. A dimension tick is a short
  // diagonal that is not itself a long wall-like run.
  if (runLengthAt(dark, w, h, x, y, "h") >= minLong && runLengthAt(dark, w, h, x, y, "v") >= minLong) return false;
  for (let dy = -reach; dy <= reach; dy++) {
    for (let dx = -reach; dx <= reach; dx++) {
      if (dx === 0 || dy === 0) continue;
      const xx = x + dx, yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
      if (!dark[yy * w + xx]) continue;
      if (runLengthAt(dark, w, h, xx, yy, "h") >= minLong || runLengthAt(dark, w, h, xx, yy, "v") >= minLong) continue;
      return true;
    }
  }
  return false;
}

// Dimension lines are long dark runs with tick marks along them.
// Witness lines are the short perpendiculars from the wall to that
// string. Neither is a slab edge.
function markDimensionNetwork(dark: Uint8Array, barrier: Uint8Array, w: number, h: number, pxPerFt: number): Uint8Array {
  const dim = new Uint8Array(w * h);
  const tickReach = Math.max(2, Math.round(0.25 * pxPerFt));
  const minRun = Math.max(4, Math.round(2 * pxPerFt));

  const markRun = (axis: "h" | "v") => {
    const major = axis === "h" ? h : w;
    const minor = axis === "h" ? w : h;
    for (let a = 0; a < major; a++) {
      let start = -1;
      for (let b = 0; b <= minor; b++) {
        const x = axis === "h" ? b : a;
        const y = axis === "h" ? a : b;
        const on = b < minor && dark[y * w + x] === 1 && barrier[y * w + x] === 0;
        if (on && start < 0) start = b;
        if (!on && start >= 0) {
          if (b - start >= minRun) {
            let ticks = 0;
            const tickAt: number[] = [];
            for (let p = start; p < b; p++) {
              const xx = axis === "h" ? p : a;
              const yy = axis === "h" ? a : p;
              if (hasDiagonalTick(dark, w, h, xx, yy, tickReach, minRun)) {
                if (tickAt.length === 0 || p - tickAt[tickAt.length - 1] > tickReach) {
                  ticks++;
                  tickAt.push(p);
                }
              }
            }
            // Two or more ticks along a long run is a dimension string.
            // A slab edge has none, or a single corner where two legs meet.
            if (ticks >= 2) {
              for (let p = start; p < b; p++) {
                const xx = axis === "h" ? p : a;
                const yy = axis === "h" ? a : p;
                dim[yy * w + xx] = 1;
              }
            }
          }
          start = -1;
        }
      }
    }
  };
  markRun("h");
  markRun("v");

  // Witness / extension lines: short runs that touch both the building
  // and a dimension string.
  const touch = Math.max(2, Math.round(0.4 * pxPerFt));
  const nearMask = (mask: Uint8Array, x: number, y: number) => {
    for (let dy = -touch; dy <= touch; dy++) {
      for (let dx = -touch; dx <= touch; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        if (mask[yy * w + xx]) return true;
      }
    }
    return false;
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!dark[i] || barrier[i] || dim[i]) continue;
      if (nearMask(barrier, x, y) && nearMask(dim, x, y)) dim[i] = 1;
    }
  }
  return dim;
}

function regionAbutsBuilding(
  labels: Int32Array,
  label: number,
  barrier: Uint8Array,
  w: number,
  h: number,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
): number {
  let abut = 0;
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      if (labels[y * w + x] !== label) continue;
      if (
        (x > 0 && barrier[y * w + (x - 1)]) ||
        (x + 1 < w && barrier[y * w + (x + 1)]) ||
        (y > 0 && barrier[(y - 1) * w + x]) ||
        (y + 1 < h && barrier[(y + 1) * w + x])
      ) {
        abut++;
      }
    }
  }
  return abut;
}

export function isPlausiblePorchRegion(widthFt: number, heightFt: number, abutFt: number): boolean {
  const depth = Math.min(widthFt, heightFt);
  const span = Math.max(widthFt, heightFt);
  if (depth < MIN_PORCH_DEPTH_FT) return false;
  if (span / Math.max(depth, 1e-6) > MAX_PORCH_ASPECT) return false;
  if (abutFt < MIN_PORCH_WALL_ABUT_FT) return false;
  return true;
}

// Open-sided porches have no wall on at least one side. After rooms are
// traced, dark slab-edge lines sitting just outside the building are
// painted as barriers so the porch becomes its own region instead of
// leaking into the page background. Dimension lines, witness lines, and
// thin high-aspect strips are never treated as porches.
export function closePorchSlabEdges(
  barrier: Uint8Array,
  dark: Uint8Array,
  w: number,
  h: number,
  pxPerFt: number,
): { barrier: Uint8Array; porchLabels: Set<number> } {
  const { labels, outsideLabel } = traceRegions(barrier, w, h);
  const next = barrier.slice();
  const isOutside = (i: number) => labels[i] === outsideLabel;
  const dimension = markDimensionNetwork(dark, barrier, w, h, pxPerFt);
  const seen = new Uint8Array(w * h);
  const stack: number[] = [];
  const touch = Math.max(2, Math.round(0.35 * pxPerFt));
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!dark[i] || !isOutside(i) || barrier[i] || dimension[i]) continue;
      let near = false;
      for (let dy = -touch; dy <= touch && !near; dy++) {
        for (let dx = -touch; dx <= touch; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
          if (barrier[yy * w + xx]) {
            near = true;
            break;
          }
        }
      }
      if (near) stack.push(i);
    }
  }
  while (stack.length > 0) {
    const i = stack.pop()!;
    if (seen[i]) continue;
    seen[i] = 1;
    const x = i % w;
    const y = (i / w) | 0;
    if (!dark[i] || !isOutside(i) || dimension[i]) continue;
    next[i] = 1;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        if (isOutside(yy * w + xx) && !dimension[yy * w + xx]) next[yy * w + xx] = 1;
      }
    }
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const j = yy * w + xx;
        if (!seen[j] && dark[j] && isOutside(j) && !dimension[j]) stack.push(j);
      }
    }
  }

  const retraced = traceRegions(next, w, h);
  const porchLabels = new Set<number>();
  for (const r of retraced.regions) {
    if (r.label === retraced.outsideLabel) continue;
    let wasOutside = 0;
    for (let y = r.minY; y <= r.maxY; y++) {
      for (let x = r.minX; x <= r.maxX; x++) {
        if (retraced.labels[y * w + x] === r.label && labels[y * w + x] === outsideLabel) wasOutside++;
      }
    }
    if (wasOutside <= r.pixelCount * 0.5 || r.pixelCount / pxPerFt / pxPerFt < MIN_ROOM_SQFT) continue;
    const widthFt = (r.maxX - r.minX + 1) / pxPerFt;
    const heightFt = (r.maxY - r.minY + 1) / pxPerFt;
    const abutFt = regionAbutsBuilding(retraced.labels, r.label, barrier, w, h, r.minX, r.minY, r.maxX, r.maxY) / pxPerFt;
    if (!isPlausiblePorchRegion(widthFt, heightFt, abutFt)) continue;
    porchLabels.add(r.label);
  }
  return { barrier: next, porchLabels };
}

export function graySelect(gray: Grayscale, test: (v: number) => boolean): Uint8Array {
  const out = new Uint8Array(gray.width * gray.height);
  for (let i = 0; i < gray.data.length; i++) if (test(gray.data[i])) out[i] = 1;
  return out;
}

// --- 5. region -> polygon: trace, simplify, right-angle snap --------
// (build-order step 5 of the 2026-12-27 FIX-ROOM-TAKEOFF workstream)

export type PolyPoint = { x: number; y: number };

function shoelaceArea(points: PolyPoint[]): number {
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum / 2;
}

// Traces one labeled region's boundary on the pixel GRID (corner
// coordinates, not pixel centers - so a 1x1px region spans exactly 1
// unit of area, matching pixelCount exactly). By construction, a
// region traced by traceRegions can't have its own interior hole (a
// barrier-enclosed chase, like a fireplace, is excluded from the
// connected component during flood fill - it was never part of this
// region's pixels), so this returns the outer boundary only: if the
// boundary-edge graph produces more than one closed loop anyway (can
// happen at a single-pixel diagonal "pinch" between two regions - rare
// at this raster resolution), the largest by enclosed area is kept.
export function traceRegionPolygon(labels: Int32Array, w: number, h: number, targetLabel: number): PolyPoint[] | null {
  const isTarget = (x: number, y: number) => x >= 0 && x < w && y >= 0 && y < h && labels[y * w + x] === targetLabel;

  // directed boundary edges, keyed by their start corner, oriented so
  // the region is always on the left while walking start -> end - that
  // makes each edge chainable into a loop by following where the
  // previous edge's end starts the next one.
  const key = (x: number, y: number) => x * (h + 1) + y;
  const next = new Map<number, PolyPoint>();

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!isTarget(x, y)) continue;
      if (!isTarget(x + 1, y)) next.set(key(x + 1, y), { x: x + 1, y: y + 1 });
      if (!isTarget(x - 1, y)) next.set(key(x, y + 1), { x, y });
      if (!isTarget(x, y + 1)) next.set(key(x + 1, y + 1), { x, y: y + 1 });
      if (!isTarget(x, y - 1)) next.set(key(x, y), { x: x + 1, y });
    }
  }
  if (next.size === 0) return null;

  const visited = new Set<number>();
  let best: PolyPoint[] | null = null;
  let bestArea = -1;
  for (const startKey of next.keys()) {
    if (visited.has(startKey)) continue;
    const loop: PolyPoint[] = [];
    let curKey = startKey;
    for (let guard = 0; guard <= next.size; guard++) {
      if (visited.has(curKey)) break;
      visited.add(curKey);
      loop.push({ x: Math.floor(curKey / (h + 1)), y: curKey % (h + 1) });
      const n = next.get(curKey);
      if (!n) break;
      const nKey = key(n.x, n.y);
      if (nKey === startKey) break;
      curKey = nKey;
    }
    if (loop.length < 4) continue;
    const area = Math.abs(shoelaceArea(loop));
    if (area > bestArea) {
      bestArea = area;
      best = loop;
    }
  }
  return best;
}

function perpendicularDistance(p: PolyPoint, a: PolyPoint, b: PolyPoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq;
  const px = a.x + t * dx;
  const py = a.y + t * dy;
  return Math.hypot(p.x - px, p.y - py);
}

function douglasPeucker(points: PolyPoint[], epsilon: number): PolyPoint[] {
  if (points.length < 3) return points;
  let maxDist = -1;
  let maxIdx = 0;
  const a = points[0];
  const b = points[points.length - 1];
  for (let i = 1; i < points.length - 1; i++) {
    const d = perpendicularDistance(points[i], a, b);
    if (d > maxDist) {
      maxDist = d;
      maxIdx = i;
    }
  }
  if (maxDist > epsilon) {
    const left = douglasPeucker(points.slice(0, maxIdx + 1), epsilon);
    const right = douglasPeucker(points.slice(maxIdx), epsilon);
    return [...left.slice(0, -1), ...right];
  }
  return [a, b];
}

// Simplifies a CLOSED polygon loop to at most epsilonPx deviation (the
// caller converts its own feet tolerance to px via pxPerFt - build-
// order step 5 specifies <=0.05ft). Standard Douglas-Peucker is defined
// on an open polyline; this adapts it to a closed loop by splitting at
// the loop's two most distant points into two open chains, simplifying
// each independently, then rejoining - avoids biasing the result
// toward whichever point happens to be first in the traced array.
export function simplifyPolygon(points: PolyPoint[], epsilonPx: number): PolyPoint[] {
  if (points.length < 4) return points;
  let iA = 0;
  let iB = 0;
  let maxDist = -1;
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      const d = Math.hypot(points[i].x - points[j].x, points[i].y - points[j].y);
      if (d > maxDist) {
        maxDist = d;
        iA = i;
        iB = j;
      }
    }
  }
  const chain1 = points.slice(iA, iB + 1);
  const chain2 = [...points.slice(iB), ...points.slice(0, iA + 1)];
  const s1 = douglasPeucker(chain1, epsilonPx);
  const s2 = douglasPeucker(chain2, epsilonPx);
  return [...s1.slice(0, -1), ...s2.slice(0, -1)];
}

// Snaps near-axis-aligned edges to exactly horizontal/vertical - real
// architectural walls are axis-aligned, so a few degrees of slop left
// after raster tracing/simplification is digitization noise, not real
// geometry. Walks the loop snapping each edge in turn (each edge's end
// point is adjusted to match its start's x or y, whichever axis it was
// already closer to) - a simple, good-enough pass for polygons that
// were already close to axis-aligned going in, which every polygon this
// pipeline produces is.
export function snapRightAngles(points: PolyPoint[], toleranceDeg = 10): PolyPoint[] {
  const out = points.map((p) => ({ ...p }));
  const n = out.length;
  for (let i = 0; i < n; i++) {
    const a = out[i];
    const b = out[(i + 1) % n];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    if (dx === 0 && dy === 0) continue;
    const angleFromHoriz = Math.abs((Math.atan2(dy, dx) * 180) / Math.PI) % 90;
    const deviation = Math.min(angleFromHoriz, 90 - angleFromHoriz);
    if (deviation > toleranceDeg) continue;
    if (Math.abs(dx) >= Math.abs(dy)) {
      out[(i + 1) % n] = { x: b.x, y: a.y };
    } else {
      out[(i + 1) % n] = { x: a.x, y: b.y };
    }
  }
  return out;
}
