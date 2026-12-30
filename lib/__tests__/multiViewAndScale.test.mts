import { describe, it, expect } from "vitest";
import { parseArchitecturalScaleText } from "../ductRouting";
import {
  detectFloorPlanViewportsFromTexts,
  isDetailScaleRatio,
  matchEmbeddedDimensionReads,
  mixedScaleBlockers,
  parseDimensionLabelToFeet,
  computeMultiDimensionRatio,
} from "../scaleGate";
import { isWholeBuildingFloorPlanSheet, isInteriorElevationSheet } from "../drawingExtraction";
import { detectElevationViews } from "../elevationTakeoff";
import type { PlanText } from "../planVectors";
import type { NormSegment } from "../pdfRoomGeometry";

const W = 2592;
const H = 1728;
const pt = (text: string, nx: number, ny: number, nw = 0.02, nh = 0.01): PlanText => ({
  text,
  size: 10,
  x0: (nx - nw / 2) * W,
  y0: (ny - nh / 2) * H,
  x1: (nx + nw / 2) * W,
  y1: (ny + nh / 2) * H,
});

describe("parseArchitecturalScaleText — unicode fractions & mixed numbers", () => {
  it("parses unicode vulgar fractions like 1½\" = 1'-0\"", () => {
    const r = parseArchitecturalScaleText(`1½" = 1'-0"`);
    expect(r).not.toBeNull();
    expect(r!.numeratorInches).toBeCloseTo(1.5, 6);
    expect(r!.denominatorFeet).toBeCloseTo(1, 6);
  });

  it("parses ¼, ¾, ⅜, ⅛ unicode fractions", () => {
    expect(parseArchitecturalScaleText(`¼" = 1'-0"`)?.numeratorInches).toBeCloseTo(0.25, 6);
    expect(parseArchitecturalScaleText(`⅜" = 1'-0"`)?.numeratorInches).toBeCloseTo(0.375, 6);
    expect(parseArchitecturalScaleText(`¾" = 1'-0"`)?.numeratorInches).toBeCloseTo(0.75, 6);
    expect(parseArchitecturalScaleText(`⅛" = 1'-0"`)?.numeratorInches).toBeCloseTo(0.125, 6);
  });
});

describe("mixedScaleBlockers with detail scales", () => {
  it("does not block a 1/4\" floor plan for a 1½\" detail scale when ignoreDetailScales is true", () => {
    expect(isDetailScaleRatio(1 / 108, 1 / 18)).toBe(true);
    expect(isDetailScaleRatio(1 / 9, 1 / 18)).toBe(false);
    const blockers = mixedScaleBlockers({
      statedScaleText: `1/4" = 1'-0"`,
      notations: [`1/4" = 1'-0"`, `1½" = 1'-0"`],
      secondaryDimensionRatios: [],
      ignoreDetailScales: true,
    });
    expect(blockers).toEqual([]);
  });

  it("still blocks when two competing plan scales exist", () => {
    const blockers = mixedScaleBlockers({
      statedScaleText: `1/4" = 1'-0"`,
      notations: [`1/4" = 1'-0"`, `1/8" = 1'-0"`],
      secondaryDimensionRatios: [],
      ignoreDetailScales: true,
    });
    expect(blockers.length).toBeGreaterThan(0);
  });
});

describe("isWholeBuildingFloorPlanSheet & isInteriorElevationSheet", () => {
  it("excludes enlarged kitchen/bath plans and MEP power/lighting sheets from whole-building floor plans", () => {
    expect(isWholeBuildingFloorPlanSheet({ name: "A-3", classification: "floor_plan", sheetTitle: "GROUND FLOOR PLAN / SECOND FLOOR PLAN" })).toBe(true);
    expect(isWholeBuildingFloorPlanSheet({ name: "A-4", classification: "floor_plan", sheetTitle: "THIRD FLOOR PLAN / FOURTH FLOOR PLAN / COLUMN PLAN DETAILS" })).toBe(true);
    expect(isWholeBuildingFloorPlanSheet({ name: "A-9", classification: "floor_plan", sheetTitle: "KITCHEN PLAN / MASTER BATH PLAN / INTERIOR ELEVATIONS" })).toBe(false);
    expect(isWholeBuildingFloorPlanSheet({ name: "A-15", classification: "floor_plan", sheetTitle: "1ST / 2ND FLOOR POWER & LIGHTING" })).toBe(false);
    expect(isWholeBuildingFloorPlanSheet({ name: "A-16", classification: "floor_plan", sheetTitle: "3RD / 4TH FLOOR POWER & LIGHTING" })).toBe(false);
    expect(isInteriorElevationSheet({ name: "A-6", sheetTitle: "BEDROOM CLOSETS / LAUNDRY ROOM ELEVATIONS / MASTER CLOSET ELEVATIONS" })).toBe(true);
    expect(isInteriorElevationSheet({ name: "A-11", sheetTitle: "EXTERIOR ELEVATIONS (NORTH & SOUTH)" })).toBe(false);
  });
});

describe("matchEmbeddedDimensionReads", () => {
  it("parses +/- suffix on dimension labels", () => {
    expect(parseDimensionLabelToFeet("34'-6\" +/-")).toBeCloseTo(34.5, 4);
    expect(parseDimensionLabelToFeet("12'-0\" ±")).toBeCloseTo(12, 4);
  });

  it("matches both continuous and split-around-label H/V dimension lines at exact 1/4\" scale", () => {
    const texts: PlanText[] = [
      pt("20'-0\"", 0.30, 0.095),
      pt("10'-0\"", 0.50, 0.335),
      pt("12'-0\"", 0.30, 0.145),
      pt("14'-0\"", 0.30, 0.195),
      pt("16'-0\"", 0.30, 0.245),
      pt("18'-0\"", 0.30, 0.295),
      pt("30'-0\"", 0.145, 0.35, 0.008, 0.02),
      pt("24'-0\"", 0.845, 0.35, 0.008, 0.02),
    ];
    const lines: NormSegment[] = [
      { x1: 0.30 - 180 / W, y1: 0.10, x2: 0.30 + 180 / W, y2: 0.10, widthPx: 1, gray: 0 },
      { x1: 0.50 - 90 / W, y1: 0.34, x2: 0.485, y2: 0.34, widthPx: 1, gray: 0 },
      { x1: 0.515, y1: 0.34, x2: 0.50 + 90 / W, y2: 0.34, widthPx: 1, gray: 0 },
      { x1: 0.30 - 108 / W, y1: 0.15, x2: 0.30 + 108 / W, y2: 0.15, widthPx: 1, gray: 0 },
      { x1: 0.30 - 126 / W, y1: 0.20, x2: 0.30 + 126 / W, y2: 0.20, widthPx: 1, gray: 0 },
      { x1: 0.30 - 144 / W, y1: 0.25, x2: 0.30 + 144 / W, y2: 0.25, widthPx: 1, gray: 0 },
      { x1: 0.30 - 162 / W, y1: 0.30, x2: 0.30 + 162 / W, y2: 0.30, widthPx: 1, gray: 0 },
      { x1: 0.15, y1: 0.20, x2: 0.15, y2: 0.20 + 540 / H, widthPx: 1, gray: 0 },
      { x1: 0.85, y1: 0.20, x2: 0.85, y2: 0.20 + 432 / H, widthPx: 1, gray: 0 },
    ];
    const reads = matchEmbeddedDimensionReads(lines, texts, W, H);
    expect(reads).toHaveLength(8);
    const multi = computeMultiDimensionRatio(reads, W, H);
    expect(multi.ratio).toBeCloseTo(1 / 18, 4);
    expect(multi.agreeingCount).toBe(8);
    expect(multi.blockers).toEqual([]);
  });
});

describe("detectFloorPlanViewportsFromTexts", () => {
  it("splits two side-by-side floor plans and excludes a bottom detail strip", () => {
    const texts: PlanText[] = [
      pt("GROUND FLOOR PLAN", 0.30, 0.62, 0.08, 0.01),
      pt("SECOND FLOOR PLAN", 0.62, 0.62, 0.08, 0.01),
      pt("COLUMN PLAN DETAIL", 0.38, 0.85, 0.08, 0.01),
      pt("COLUMN PLAN DETAIL", 0.55, 0.85, 0.08, 0.01),
    ];
    const { floorViewports, detailExclusionYMin } = detectFloorPlanViewportsFromTexts(texts, W, H, 1 / 18);
    expect(floorViewports).toHaveLength(2);
    expect(floorViewports[0]!.floorLevel).toBe(1);
    expect(floorViewports[1]!.floorLevel).toBe(2);
    expect(floorViewports[0]!.bbox.x1).toBeLessThan(floorViewports[1]!.bbox.x0 + 0.001);
    expect(detailExclusionYMin).not.toBeNull();
    expect(detailExclusionYMin!).toBeGreaterThan(0.62);
    expect(detailExclusionYMin!).toBeLessThan(0.85);
  });
});

describe("detectElevationViews — compass-labeled elevations", () => {
  it("detects EAST / WEST / NORTH / SOUTH elevations when front/right/rear/left labels are absent", () => {
    const pv = {
      widthPt: W,
      heightPt: H,
      fills: [],
      lines: [],
      layers: [],
      texts: [
        pt("EAST ELEVATION", 0.45, 0.42, 0.06, 0.01),
        pt("WEST ELEVATION", 0.45, 0.86, 0.06, 0.01),
      ],
    };
    const views = detectElevationViews(pv as unknown as Parameters<typeof detectElevationViews>[0], 16, "A-12", "S");
    expect(views).toHaveLength(2);
    expect(views[0]!.side).toBe("right");
    expect(views[1]!.side).toBe("left");
  });
});
