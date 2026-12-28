// Per-viewport scale on a mixed-scale sheet (takeoff standard v4, 2B).
// A sheet can carry a floor plan at one scale and an enlarged plan or
// detail at another. Measuring the whole page at one ratio would size
// the second drawing wrong. This module:
//   1. clusters tick-validated dimension reads by where they sit on the
//      page (connected components of nearby labels),
//   2. calibrates each cluster on its own reads, never borrowing another
//      cluster's ratio,
//   3. reports whether every cluster that looks like a drawing could be
//      confirmed, so the sheet gate can measure per viewport instead of
//      blocking the whole page.
//
// Pure: no OCR, no PDF. The extract route already has the OCR'd reads.
import {
  MIN_AGREEING_DIMENSION_CANDIDATES,
  SCALE_AGREEMENT_TOLERANCE_PCT,
  parseSingleDimension,
  type DimensionLineCandidate,
} from "./scaleGate";

export type { DimensionLineCandidate };

export type NormBox = { x0: number; y0: number; x1: number; y1: number };

export type DimensionRead = { candidate: DimensionLineCandidate; ocrText: string };

export type ViewportCalibration = {
  id: number;
  /** union of this viewport's dimension-label crops, padded so the
   *  drawing itself (which sits inside its dimension strings) is inside. */
  bbox: NormBox;
  ratio: number | null;
  agreeingCount: number;
  readCount: number;
  status: "confirmed" | "unresolved";
  blockers: string[];
};

export type ViewportPlan = {
  viewports: ViewportCalibration[];
  /** true when the sheet mixes scales AND every spatial cluster that
   *  produced a usable dimension cluster confirmed its own ratio. */
  canMeasurePerViewport: boolean;
  /** distinct confirmed ratios, grouped within SCALE_AGREEMENT_TOLERANCE_PCT. */
  distinctRatios: number[];
  blockers: string[];
};

// Two dimension labels belong to the same drawing when they are closer
// than this page fraction. A floor plan's own strings chain around the
// building well inside this; a second drawing in another corner of the
// sheet sits farther away. 0.12 of a 36x24 sheet is about 4 inches of
// paper, large enough to chain a plan's dimensions and small enough to
// keep a remote detail separate. Not a project-specific coordinate.
export const VIEWPORT_CLUSTER_GAP_NORM = 0.12;
const VIEWPORT_BBOX_PAD_NORM = 0.04;

export function candidateCenter(c: DimensionLineCandidate): { x: number; y: number } {
  return { x: (c.labelCropNorm.x0 + c.labelCropNorm.x1) / 2, y: (c.labelCropNorm.y0 + c.labelCropNorm.y1) / 2 };
}

function dist(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function unionBox(boxes: NormBox[], pad: number): NormBox {
  return {
    x0: Math.max(0, Math.min(...boxes.map((b) => b.x0)) - pad),
    y0: Math.max(0, Math.min(...boxes.map((b) => b.y0)) - pad),
    x1: Math.min(1, Math.max(...boxes.map((b) => b.x1)) + pad),
    y1: Math.min(1, Math.max(...boxes.map((b) => b.y1)) + pad),
  };
}

function ratiosAgree(a: number, b: number): boolean {
  return (Math.abs(a - b) / Math.max(a, b)) * 100 <= SCALE_AGREEMENT_TOLERANCE_PCT;
}

// Connected components of reads whose label centers are within
// VIEWPORT_CLUSTER_GAP_NORM. Unreadable OCR still clusters (position is
// geometric) so a failed read does not split a drawing in two.
export function clusterDimensionReads(reads: DimensionRead[], gapNorm = VIEWPORT_CLUSTER_GAP_NORM): DimensionRead[][] {
  if (reads.length === 0) return [];
  const parent = reads.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const centers = reads.map((r) => candidateCenter(r.candidate));
  for (let i = 0; i < reads.length; i++) {
    for (let j = i + 1; j < reads.length; j++) {
      if (dist(centers[i], centers[j]) <= gapNorm) parent[find(i)] = find(j);
    }
  }
  const groups = new Map<number, DimensionRead[]>();
  reads.forEach((r, i) => {
    const root = find(i);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root)!.push(r);
  });
  return [...groups.values()].sort((a, b) => b.length - a.length);
}

function calibrateCluster(reads: DimensionRead[], pageWidthPt: number, pageHeightPt: number, id: number): ViewportCalibration {
  const bbox = unionBox(
    reads.map((r) => r.candidate.labelCropNorm),
    VIEWPORT_BBOX_PAD_NORM,
  );
  // A viewport is a smaller drawing than a whole sheet, so the sheet-wide
  // floor of 8 candidates would reject a real enlarged plan that only
  // carries a handful of strings. Agreement still needs 3 mutually
  // agreeing reads and both axes, and the 1% tolerance is unchanged.
  if (reads.length < MIN_AGREEING_DIMENSION_CANDIDATES) {
    return {
      id,
      bbox,
      ratio: null,
      agreeingCount: 0,
      readCount: reads.length,
      status: "unresolved",
      blockers: [`Viewport ${id} has only ${reads.length} dimension read(s) - need at least ${MIN_AGREEING_DIMENSION_CANDIDATES} agreeing.`],
    };
  }
  // computeMultiDimensionRatio itself requires MIN_DIMENSION_LINE_CANDIDATES
  // (8) reads. For a viewport we run the same agreement logic on this
  // cluster only, with the agreeing-count floor, by padding the call
  // through a local copy of the clustering rules.
  const parsed: { ratio: number; axis: "h" | "v" }[] = [];
  for (const { candidate, ocrText } of reads) {
    const feet = parseSingleDimension(ocrText);
    if (feet == null) continue;
    const pagePoints = candidate.drawnLengthNorm * (candidate.axis === "h" ? pageWidthPt : pageHeightPt);
    if (pagePoints <= 0) continue;
    parsed.push({ ratio: feet / pagePoints, axis: candidate.axis });
  }
  const agrees = (a: number, b: number) => ratiosAgree(a, b);
  let best: typeof parsed | null = null;
  for (const seed of parsed) {
    const members = parsed.filter((p) => agrees(p.ratio, seed.ratio));
    if (!best || members.length > best.length) best = members;
  }
  if (!best || best.length < MIN_AGREEING_DIMENSION_CANDIDATES) {
    return {
      id,
      bbox,
      ratio: null,
      agreeingCount: best?.length ?? 0,
      readCount: reads.length,
      status: "unresolved",
      blockers: [`Viewport ${id}: only ${best?.length ?? 0} of ${parsed.length} readable dimension(s) agree within ${SCALE_AGREEMENT_TOLERANCE_PCT}%.`],
    };
  }
  const hasH = best.some((m) => m.axis === "h");
  const hasV = best.some((m) => m.axis === "v");
  if (!hasH || !hasV) {
    return {
      id,
      bbox,
      ratio: null,
      agreeingCount: best.length,
      readCount: reads.length,
      status: "unresolved",
      blockers: [`Viewport ${id}: agreeing dimensions are all ${hasH ? "horizontal" : "vertical"} - need both axes.`],
    };
  }
  // A second agreeing cluster inside THIS viewport means the bound mixed
  // two drawings - do not pick one scale for both.
  const mainRatio = best.reduce((s, m) => s + m.ratio, 0) / best.length;
  const rest = parsed.filter((p) => !best!.includes(p));
  let second: typeof parsed | null = null;
  for (const seed of rest) {
    const members = rest.filter((p) => agrees(p.ratio, seed.ratio));
    if (!second || members.length > second.length) second = members;
  }
  if (second && second.length >= MIN_AGREEING_DIMENSION_CANDIDATES) {
    const other = second.reduce((s, m) => s + m.ratio, 0) / second.length;
    if (!agrees(other, mainRatio)) {
      return {
        id,
        bbox,
        ratio: null,
        agreeingCount: best.length,
        readCount: reads.length,
        status: "unresolved",
        blockers: [`Viewport ${id} still holds two disagreeing dimension scales - the drawings were not separated.`],
      };
    }
  }
  return {
    id,
    bbox,
    ratio: mainRatio,
    agreeingCount: best.length,
    readCount: reads.length,
    status: "confirmed",
    blockers: [],
  };
}

export function planViewportMeasurement(
  reads: DimensionRead[],
  pageWidthPt: number,
  pageHeightPt: number,
): ViewportPlan {
  const clusters = clusterDimensionReads(reads);
  const viewports = clusters.map((cluster, i) => calibrateCluster(cluster, pageWidthPt, pageHeightPt, i + 1));
  const confirmed = viewports.filter((v) => v.status === "confirmed" && v.ratio != null);
  const distinctRatios: number[] = [];
  for (const v of confirmed) {
    if (!distinctRatios.some((r) => ratiosAgree(r, v.ratio!))) distinctRatios.push(v.ratio!);
  }
  const mixed = distinctRatios.length > 1;
  const unresolved = viewports.filter((v) => v.status !== "confirmed");
  const canMeasurePerViewport = mixed && unresolved.length === 0 && confirmed.length >= 2;
  const blockers: string[] = [];
  if (mixed && !canMeasurePerViewport) {
    blockers.push(
      ...unresolved.flatMap((v) => v.blockers),
      "This sheet mixes drawing scales and the viewports could not each be confirmed - nothing on the sheet is measured at another viewport's scale.",
    );
  }
  return { viewports, canMeasurePerViewport, distinctRatios, blockers };
}

export function pointInViewport(xNorm: number, yNorm: number, bbox: NormBox): boolean {
  return xNorm >= bbox.x0 && xNorm <= bbox.x1 && yNorm >= bbox.y0 && yNorm <= bbox.y1;
}

export function assignPointToViewport(xNorm: number, yNorm: number, viewports: ViewportCalibration[]): ViewportCalibration | null {
  const hits = viewports.filter((v) => pointInViewport(xNorm, yNorm, v.bbox));
  if (hits.length === 1) return hits[0];
  if (hits.length > 1) {
    // Overlap: pick the viewport whose bbox center is nearest, never a
    // neighbour's scale by default of sheet order.
    let best = hits[0];
    let bestD = Infinity;
    for (const v of hits) {
      const cx = (v.bbox.x0 + v.bbox.x1) / 2;
      const cy = (v.bbox.y0 + v.bbox.y1) / 2;
      const d = Math.hypot(xNorm - cx, yNorm - cy);
      if (d < bestD) {
        bestD = d;
        best = v;
      }
    }
    return best;
  }
  // Outside every bbox: nearest confirmed viewport, but only if it is
  // closer than the cluster gap - otherwise leave unassigned so a stray
  // region is not measured at a remote drawing's scale.
  let best: ViewportCalibration | null = null;
  let bestD = Infinity;
  for (const v of viewports) {
    const cx = Math.min(Math.max(xNorm, v.bbox.x0), v.bbox.x1);
    const cy = Math.min(Math.max(yNorm, v.bbox.y0), v.bbox.y1);
    const d = Math.hypot(xNorm - cx, yNorm - cy);
    if (d < bestD) {
      bestD = d;
      best = v;
    }
  }
  if (best && bestD <= VIEWPORT_CLUSTER_GAP_NORM) return best;
  return null;
}
