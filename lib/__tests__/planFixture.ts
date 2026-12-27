// A made-up house, in feet, drawn the way CAD exports it: walls as filled
// gray shapes, doors and headers as lines. No client data.
import type { PlanFill, PlanLine, PlanText, PlanVectors, Pt } from "../planVectors";

export const PT = 18; // 1/4" = 1'-0"
export const FPP = 1 / PT;

export type Transform = "none" | "rotate" | "mirror";

const WALL = 0.64;

export function housePlan(opts: { transform?: Transform; wallLayer?: string; triangles?: boolean; names?: boolean; windows?: boolean } = {}): PlanVectors {
  const { transform = "none", wallLayer = "WALL", triangles = false, names = true, windows = false } = opts;
  const [W, H] = [80, 60]; // sheet, feet
  const at = (x: number, y: number): Pt => {
    const [px, py] = [(x + 8) * PT, (y + 8) * PT];
    return transform === "rotate" ? [H * PT - py, px] : transform === "mirror" ? [W * PT - px, py] : [px, py];
  };
  const fills: PlanFill[] = [];
  const lines: PlanLine[] = [];
  const texts: PlanText[] = [];
  const wall = (x0: number, y0: number, x1: number, y1: number) => {
    const [a, b, c, d] = [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];
    for (const r of triangles ? [[a, b, c], [a, c, d]] : [[a, b, c, d]]) fills.push({ tone: WALL, layer: wallLayer, rings: [r], evenOdd: false });
  };
  const line = (x1: number, y1: number, x2: number, y2: number, tone = 0, layer = "") => {
    const [p, q] = [at(x1, y1), at(x2, y2)];
    lines.push({ x1: p[0], y1: p[1], x2: q[0], y2: q[1], tone, layer, curved: false });
  };
  const text = (t: string, x: number, y: number, size = 12) => {
    const [cx, cy] = at(x, y);
    const w = t.length * size * 0.6;
    texts.push({ text: t, size, x0: cx - w / 2, y0: cy - size / 2, x1: cx + w / 2, y1: cy + size / 2 });
  };

  // outside walls, with an 18 ft garage door shown only by its header
  if (windows) {
    // 4 ft window set into the outer part of the wall, a thin strip behind it
    wall(0, 0, 5, 0.5);
    wall(5, 0.4, 9, 0.5);
    wall(9, 0, 60, 0.5);
    for (const y of [0.05, 0.15, 0.3]) line(5, y, 9, y);
    text("B", 7, -1.5, 8);
  } else wall(0, 0, 60, 0.5);
  wall(0, 0, 0.5, 40);
  wall(59.5, 0, 60, 40);
  if (windows) {
    // a pair of 3 ft windows, a 3 ft solid door, and a tag with no opening
    wall(0, 39.5, 10, 40);
    wall(16.3, 39.5, 25, 40);
    wall(28, 39.5, 41, 40);
    line(10, 39.6, 16.3, 39.6);
    line(10, 39.9, 16.3, 39.9);
    line(25, 39.5, 27.1, 37.4);
    text("A", 13, 41.5, 8);
    text("1", 26.5, 41.5, 8);
  } else wall(0, 39.5, 41, 40);
  wall(59, 39.5, 60, 40);
  line(41, 39.6, 59, 39.6, 0.6);
  line(41, 39.9, 59, 39.9, 0.6);
  // garage wall, 3 ft door in an up-and-down wall
  wall(40, 0.5, 40.5, 25);
  wall(40, 28, 40.5, 39.5);
  line(40, 25, 37.9, 27.1);
  // cross wall, 3 ft door in an across wall
  wall(0.5, 20, 10, 20.5);
  wall(13, 20, 40, 20.5);
  line(10, 20.5, 12.1, 22.6);
  // 16 ft cased opening shown by black dashes
  wall(20, 0.5, 20.5, 2);
  wall(20, 18, 20.5, 20);
  for (let y = 2.2; y < 17.8; y += 1.2) line(20, y, 20, y + 0.8);
  // 12 sf closet with a 2.5 ft door
  wall(0.5, 36, 1, 36.5);
  wall(3.5, 36, 5, 36.5);
  wall(4.5, 36.5, 5, 39.5);
  line(1, 36, 2.8, 34.2);
  // stair treads and a dimension line: neither is a wall
  for (let x = 25; x <= 35; x += 0.9) line(x, 30, x, 33.5);
  line(0.5, 25, 40, 25);

  if (names) {
    text("BEDROOM #2", 10, 10);
    text("11' CEILING", 10, 11.2, 8);
    text("STUDY", 30, 10);
    text("LIVING ROOM", 15, 28);
    text("CLOSET", 2.5, 38);
    text("2-CAR GARAGE", 50, 20);
    text("CABS ABOVE", 30, 37, 8);
  }
  const [widthPt, heightPt] = transform === "rotate" ? [H * PT, W * PT] : [W * PT, H * PT];
  return { widthPt, heightPt, fills, lines, texts, imageCoverage: 0 };
}

/** clear inside areas, worked out by hand from the walls above. */
export const HOUSE_ROOMS: Record<string, number> = {
  "BEDROOM #2": 19.5 * 19.5,
  STUDY: 19.5 * 19.5,
  "LIVING ROOM": 39.5 * 19 - 4.5 * 3.5,
  CLOSET: 4 * 3,
  "2-CAR GARAGE": 19 * 39,
};
