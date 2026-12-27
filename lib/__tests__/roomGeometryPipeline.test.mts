import { describe, it, expect } from "vitest";
import { inflateSync } from "node:zlib";
import { PDFDocument, StandardFonts, degrees, rgb } from "pdf-lib";
import { checkPrintedArea, runRoomGeometryStage } from "../roomGeometryPipeline";
import { traceRooms } from "../vectorRoomTracer";
import { parsePlanVectors, type PlanVectors } from "../planVectors";
import { chooseNames, joinNear, nameFromLabelText } from "../roomLabels";
import { agreeOnRatio, feetFromLabelText } from "../dimensionScale";
import { strokesToPngDataUri } from "../strokeImage";
import { FPP, HOUSE_ROOMS, PT, housePlan, type Transform } from "./planFixture";

const noOcr = async () => {
  throw new Error("OCR must not run when the PDF has real text");
};
const run = (plan: PlanVectors, extra: Partial<Parameters<typeof runRoomGeometryStage>[0]> = {}) =>
  runRoomGeometryStage({ plan, agreedRatioFeetPerPoint: FPP, ocr: noOcr, ...extra });

function expectHouse(rooms: { name: string; netAreaSqft: number }[]) {
  expect(rooms.map((r) => r.name).sort()).toEqual(Object.keys(HOUSE_ROOMS).sort());
  for (const r of rooms) expect(Math.abs(r.netAreaSqft / HOUSE_ROOMS[r.name] - 1)).toBeLessThan(0.005);
}

describe("room tracing", () => {
  // Doors in both wall directions, a 16 ft dashed opening, an 18 ft garage
  // door, a 12 sf closet, stair treads and a dimension line, in one plan.
  // The replaced method failed on every one of these except the last.
  it.each<Transform>(["none", "rotate", "mirror"])("measures every room, sheet %s", async (transform) => {
    const res = await run(housePlan({ transform }));
    expectHouse(res.rooms);
    expect(Math.abs(res.shellSqft! / 2400 - 1)).toBeLessThan(0.005);
  });

  it("reads walls exported as pairs of triangles, and walls with no layer name", async () => {
    expectHouse((await run(housePlan({ triangles: true, wallLayer: "" }))).rooms);
  });

  it("does not close a gap the drawing shows nothing in", () => {
    const plan = housePlan();
    // remove the leaf of the 3 ft door between bedroom and living room
    const leaf = plan.lines.findIndex((l) => Math.abs(l.x1 - 18 * PT) < 1 && Math.abs(l.y1 - 28.5 * PT) < 1);
    expect(leaf).toBeGreaterThanOrEqual(0);
    plan.lines.splice(leaf, 1);
    const res = traceRooms(plan, FPP);
    expect(res.status === "traced" && res.rooms.length).toBe(4);
  });

  it("gives a reason and no areas when it cannot read the sheet", async () => {
    const picture = { ...housePlan(), fills: [], imageCoverage: 0.9 };
    const res = await run(picture);
    expect(res.rooms).toEqual([]);
    expect(res.shellSqft).toBeNull();
    expect(res.unresolvedNotes[0]).toMatch(/picture or scan/);
    // walls present, but nothing shows where the openings close
    expect(traceRooms({ ...housePlan(), lines: [] }, FPP).status).toBe("unresolved");
  });

  it("reports wall thickness from the drawing, and inside vs outside walls", async () => {
    const { wallSegments } = await run(housePlan());
    for (const w of wallSegments) expect(w.thicknessIn!).toBeCloseTo(6, 0);
    const near = (x: number) => wallSegments.find((w) => w.orientationDeg === 90 && Math.abs(w.startXFt - x - 8) < 0.3)!;
    expect(near(40.25).wallType).toBe("interior");
    expect(near(0.25).wallType).toBe("exterior");
  });
});

describe("room names", () => {
  it("keeps two names in one open space as one region with the total area", async () => {
    const plan = housePlan();
    plan.texts.push({ text: "KITCHEN", size: 12, x0: 40 * PT, y0: 40 * PT, x1: 43 * PT, y1: 40.7 * PT });
    const res = await run(plan);
    const open = res.rooms.find((r) => r.labels.length > 1)!;
    expect(open.labels.sort()).toEqual(["KITCHEN", "LIVING ROOM"]);
    expect(open.netAreaSqft).toBeCloseTo(HOUSE_ROOMS["LIVING ROOM"], -1);
    expect(open.confidence).toBeLessThan(0.75);
    expect(res.unresolvedNotes.some((n) => /share one open space/.test(n))).toBe(true);
  });

  it("asks for a name instead of borrowing the neighbor's", async () => {
    const plan = housePlan();
    plan.texts = plan.texts.filter((t) => t.text !== "STUDY");
    const res = await run(plan);
    expect(res.rooms).toHaveLength(4);
    expect(res.unresolvedNotes.some((n) => /unnamed space of 380 sf/.test(n))).toBe(true);
    // the bedroom opens into it, so the bedroom may be only part of a room
    const checked = await run(plan, { printedAreas: [{ label: "LIVING", sqft: 1600 }, { label: "GARAGE", sqft: 800 }] });
    expect(checked.sheetCheck.status).toBe("pass");
    expect(checked.rooms.find((r) => r.name === "BEDROOM #2")!.confidence).toBe(0.6);
    expect(checked.rooms.find((r) => r.name === "2-CAR GARAGE")!.confidence).toBe(0.9);
  });

  it("strips heights, dimensions and tags but keeps spelling and numbers", () => {
    expect(nameFromLabelText("BEDROOM #2\n10'-Ø\" CLG.")).toBe("BEDROOM #2");
    expect(nameFromLabelText("UTILITY\nROOM\n10'-0\" CLG.")).toBe("UTILITY ROOM");
    expect(nameFromLabelText("10'-0\" CLG.")).toBe("");
    expect(nameFromLabelText("6A/A8.0")).toBe("");
    expect(chooseNames(["LINEN", "KNEE\nSPACE", "MASTER BATHROOM"])).toEqual(["MASTER BATHROOM"]);
    expect(chooseNames(["LINEN"])).toEqual(["LINEN"]);
    expect(chooseNames(["DINING ROOM", "DW", "KITCHEN", "REF."])).toEqual(["DINING ROOM", "KITCHEN"]);
  });

  it("joins pieces of one label", () => {
    const b = (x0: number, x1: number) => ({ x0, x1, y0: 0.5, y1: 0.51 });
    expect(joinNear([b(0.1, 0.12), b(0.123, 0.14), b(0.3, 0.32)], 5, 1000, 1000)).toHaveLength(2);
  });
});

describe("check against the printed area", () => {
  const rows = (living: number) => [
    { label: "MAIN LIVING", sqft: living },
    { label: "2-CAR GARAGE", sqft: 800 },
    { label: "FRONT PORCH", sqft: 200 },
    { label: "TOTAL", sqft: living + 1000 },
  ];
  it("confirms rooms only when the total agrees", async () => {
    const good = await run(housePlan(), { printedAreas: rows(1600) });
    expect(good.sheetCheck.status).toBe("pass");
    expect(good.rooms.every((r) => r.confidence === 0.9)).toBe(true);
    const bad = await run(housePlan(), { printedAreas: rows(1840) }); // 10% high
    expect(bad.sheetCheck.status).toBe("fail");
    expect(bad.rooms.every((r) => r.confidence <= 0.5)).toBe(true);
    expect((await run(housePlan())).rooms.every((r) => r.confidence < 0.75)).toBe(true);
  });
  it("does not guess which rows belong to a sheet", () => {
    expect(checkPrintedArea(800, ["BONUS ROOM"], rows(1600)).status).toBe("unchecked");
    expect(checkPrintedArea(2400, ["GARAGE"], [...rows(1600), { label: "A/C 2ND ZONE LIVING", sqft: 5 }, { label: "HEATED", sqft: 9 }]).status).toBe("unchecked");
  });
});

describe("scale from written dimensions", () => {
  const r = (axis: "h" | "v", feet: number, pt = feet * PT) => ({ axis, feet, lengthPt: pt });
  it("accepts agreement in both directions and outvotes a misread", () => {
    const res = agreeOnRatio([r("h", 85), r("h", 21.5), r("v", 58), r("v", 10, 16.33 * PT)]);
    expect(res!.feetPerPoint).toBeCloseTo(FPP, 6);
    expect(res!.agreeing).toBe(3);
  });
  it("refuses one direction only, too few, or no majority", () => {
    expect(agreeOnRatio([r("h", 85), r("h", 20), r("h", 10)])).toBeNull();
    expect(agreeOnRatio([r("h", 85), r("v", 20)])).toBeNull();
    expect(agreeOnRatio([r("h", 85), r("v", 20), r("v", 9), r("h", 5, 200), r("h", 6, 300), r("v", 7, 50)])).toBeNull();
  });
  it("never reads an area or ceiling height as a dimension", () => {
    expect(feetFromLabelText("553 S.F.")).toBeNull();
    expect(feetFromLabelText("10'-0\" CLG.")).toBeNull();
    expect(feetFromLabelText("85'-Ø\"")).toBe(85);
  });
});

describe("label pictures", () => {
  it("draws the strokes inside the box and lays upright lettering flat", () => {
    const line = { x1: 50, y1: 20, x2: 50, y2: 80, tone: 0, layer: "", curved: false };
    const uri = strokesToPngDataUri({ widthPt: 100, heightPt: 100 }, [line], { x0: 0.4, y0: 0.1, x1: 0.6, y1: 0.9 });
    const png = Buffer.from(uri.split(",")[1], "base64");
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([400, 100]);
    const pixels = inflateSync(png.subarray(41, 41 + png.readUInt32BE(33)));
    const at = (x: number, y: number) => pixels[y * 401 + 1 + x];
    expect([at(200, 50), at(200, 20), at(10, 50)]).toEqual([0, 255, 255]);
  });
});

describe("reading a PDF", () => {
  it.each([0, 90])("keeps fills, tones and text in place at page rotation %i", async (angle) => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([600, 400]);
    page.drawRectangle({ x: 100, y: 50, width: 200, height: 10, color: rgb(0.5, 0.5, 0.5) });
    page.drawLine({ start: { x: 10, y: 20 }, end: { x: 90, y: 20 }, color: rgb(0, 0, 0) });
    page.drawText("KITCHEN", { x: 300, y: 200, size: 12, font: await doc.embedFont(StandardFonts.Helvetica) });
    page.setRotation(degrees(angle));
    const plan = await parsePlanVectors(Buffer.from(await doc.save()), 1);
    expect([plan.widthPt, plan.heightPt]).toEqual(angle ? [400, 600] : [600, 400]);
    const pts = plan.fills.find((f) => f.tone === 0.5)!.rings.flat();
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)].map(Math.round);
    expect(box).toEqual(angle ? [50, 100, 60, 300] : [100, 340, 300, 350]);
    expect(plan.lines).toHaveLength(1);
    expect(plan.texts[0]).toMatchObject({ text: "KITCHEN", size: 12 });
    const cx = (plan.texts[0].x0 + plan.texts[0].x1) / 2;
    expect(angle ? cx : plan.texts[0].x0).toBeCloseTo(angle ? 206 : 300, 0);
  });
});
