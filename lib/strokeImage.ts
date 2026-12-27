// Draws a small area of a plan sheet to a PNG straight from its line work,
// for OCR. This replaces screenshots of Chromium's PDF viewer for reading
// labels: the viewer scales and offsets pages differently between Chromium
// versions, so a crop could silently show the wrong part of the sheet.
import { deflateSync } from "node:zlib";
import type { PlanLine, PlanVectors } from "./planVectors";
import type { NormBox } from "./roomLabels";

const SCALE = 5; // pixels per point
const PEN = 0.45; // half the pen width, points
const MAX_PX = 1500;

export function strokesToPngDataUri(plan: Pick<PlanVectors, "widthPt" | "heightPt">, lines: PlanLine[], box: NormBox): string {
  const [x0, y0, x1, y1] = [box.x0 * plan.widthPt, box.y0 * plan.heightPt, box.x1 * plan.widthPt, box.y1 * plan.heightPt];
  const [bw, bh] = [x1 - x0, y1 - y0];
  const s = Math.min(SCALE, MAX_PX / Math.max(bw, bh));
  const turn = bh > 1.4 * bw; // lettering that runs up the page: lay it flat
  const w = Math.max(1, Math.ceil((turn ? bh : bw) * s));
  const h = Math.max(1, Math.ceil((turn ? bw : bh) * s));
  const px = new Uint8Array(w * h).fill(255);
  const map = (x: number, y: number) => (turn ? [(y1 - y) * s, (x - x0) * s] : [(x - x0) * s, (y - y0) * s]);
  const r = Math.max(0.8, PEN * s);
  for (const l of lines) {
    if (Math.max(l.x1, l.x2) < x0 || Math.min(l.x1, l.x2) > x1 || Math.max(l.y1, l.y2) < y0 || Math.min(l.y1, l.y2) > y1) continue;
    const [ax, ay] = map(l.x1, l.y1);
    const [bx, by] = map(l.x2, l.y2);
    const len2 = (bx - ax) ** 2 + (by - ay) ** 2 || 1;
    for (let y = Math.max(0, Math.floor(Math.min(ay, by) - r - 1)); y <= Math.min(h - 1, Math.max(ay, by) + r + 1); y++) {
      for (let x = Math.max(0, Math.floor(Math.min(ax, bx) - r - 1)); x <= Math.min(w - 1, Math.max(ax, bx) + r + 1); x++) {
        const t = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / len2));
        const d = Math.hypot(x - ax - t * (bx - ax), y - ay - t * (by - ay));
        const shade = Math.round(255 * Math.max(0, Math.min(1, d - r + 0.5)));
        if (shade < px[y * w + x]) px[y * w + x] = shade;
      }
    }
  }
  return `data:image/png;base64,${grayPng(px, w, h).toString("base64")}`;
}

// node:zlib only has crc32 from Node 22, so keep a small one here.
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

function grayPng(px: Uint8Array, w: number, h: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head[8] = 8; // 8-bit grayscale; the rest stay 0
  const rows = Buffer.alloc((w + 1) * h);
  for (let y = 0; y < h; y++) rows.set(px.subarray(y * w, (y + 1) * w), y * (w + 1) + 1);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", head), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0)),
  ]);
}
