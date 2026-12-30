// Reads one plan sheet out of a CAD-exported PDF as real vector data:
// filled shapes (with tone, layer and true outline), stroked lines (with
// layer), and any real text. lib/vectorRoomTracer.ts turns this into rooms.
//
// Kept separate from lib/pdfRoomGeometry.ts's parsePageSegments, which
// mixes fills and strokes together, drops layer names and ignores form
// XObjects - all three matter for finding walls.
//
// Coordinates are PDF points on the page AS DISPLAYED (rotation applied),
// origin top-left. Server-only.

export type Pt = [number, number];

export type PlanFill = {
  /** 0 = black, 1 = white. */
  tone: number;
  /** upper-case layer name without any xref prefix; "" if none. */
  layer: string;
  rings: Pt[][];
  evenOdd: boolean;
};

export type PlanLine = {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  tone: number;
  layer: string;
  /** chord of a path containing a curve, such as a door swing. */
  curved: boolean;
};

/** size = lettering height in points, whatever the text's angle. */
export type PlanText = { text: string; size: number; x0: number; y0: number; x1: number; y1: number };

export type PlanVectors = {
  widthPt: number;
  heightPt: number;
  fills: PlanFill[];
  lines: PlanLine[];
  texts: PlanText[];
  /** share of the page covered by embedded pictures, 0 to 1. */
  imageCoverage: number;
};

type Mat = [number, number, number, number, number, number];
const mul = (m: Mat, n: Mat): Mat => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];
const at = (m: Mat, x: number, y: number): Pt => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

function toneOf(arg: unknown): number | null {
  const hex = String(arg).replace("#", "");
  if (!/^[0-9a-f]{6}$/i.test(hex)) return null;
  const v = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return (v[0] + v[1] + v[2]) / 3 / 255;
}

const cleanLayer = (name: unknown) => String(name ?? "").toUpperCase().split("|").pop()!.trim();

export async function parsePlanVectors(pdfBuffer: Buffer, pageNumber: number): Promise<PlanVectors> {
  // Literal import on purpose - see lib/pdfRoomGeometry.ts's loadPdfjs.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const pdfjs: any = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await pdfjs.getDocument({ data: new Uint8Array(pdfBuffer) }).promise;
  try {
    const page = await doc.getPage(pageNumber);
    const viewport = page.getViewport({ scale: 1 });
    const ops = await page.getOperatorList();
    const layers = await doc.getOptionalContentConfig();
    const OPS = pdfjs.OPS;

    const fills: PlanFill[] = [];
    const lines: PlanLine[] = [];
    let imageArea = 0;

    type State = { ctm: Mat; stroke: number; fill: number | null };
    let st: State = { ctm: [...viewport.transform] as Mat, stroke: 0, fill: 0 };
    const stack: State[] = [];
    const push = () => stack.push({ ...st });
    const pop = () => {
      st = stack.pop() ?? st;
    };
    // Marked content nests; non-layer entries hold their parent's value.
    const marked: { layer: string; hidden: boolean }[] = [];
    const cur = () => marked[marked.length - 1] ?? { layer: "", hidden: false };

    const fillOps = new Set([OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
    const evenOddOps = new Set([OPS.eoFill, OPS.eoFillStroke, OPS.closeEOFillStroke]);
    const strokeOps = new Set([OPS.stroke, OPS.closeStroke, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
    const closeOps = new Set([OPS.closeStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);

    for (let i = 0; i < ops.fnArray.length; i++) {
      const fn = ops.fnArray[i];
      const args = ops.argsArray[i];
      switch (fn) {
        case OPS.save:
          push();
          break;
        case OPS.restore:
          pop();
          break;
        case OPS.transform:
          st.ctm = mul(st.ctm, args as Mat);
          break;
        case OPS.paintFormXObjectBegin:
          push();
          if (args?.[0]) st.ctm = mul(st.ctm, args[0] as Mat);
          break;
        case OPS.paintFormXObjectEnd:
          pop();
          break;
        case OPS.setStrokeRGBColor:
          st.stroke = toneOf(args[0]) ?? st.stroke;
          break;
        case OPS.setFillRGBColor:
          st.fill = toneOf(args[0]);
          break;
        case OPS.setFillColorN: // a pattern fill has no single tone
          st.fill = null;
          break;
        case OPS.beginMarkedContent:
          marked.push(cur());
          break;
        case OPS.beginMarkedContentProps: {
          const parent = cur();
          if (args[0] !== "OC" || !args[1]) {
            marked.push(parent);
            break;
          }
          const id = args[1].id ?? args[1].ids?.[0];
          marked.push({
            layer: cleanLayer(id ? layers.getGroup(id)?.name : ""),
            hidden: parent.hidden || !layers.isVisible(args[1]),
          });
          break;
        }
        case OPS.endMarkedContent:
          marked.pop();
          break;
        case OPS.paintImageXObject:
        case OPS.paintInlineImageXObject:
        case OPS.paintImageMaskXObject:
          imageArea += Math.abs(st.ctm[0] * st.ctm[3] - st.ctm[1] * st.ctm[2]);
          break;
        case OPS.constructPath: {
          const paint = args[0] as number;
          const { layer, hidden } = cur();
          if (hidden || (!fillOps.has(paint) && !strokeOps.has(paint))) break;
          const rings: Pt[][] = [];
          let curved = false;
          let ring: Pt[] = [];
          const flush = () => {
            if (ring.length >= 2) rings.push(ring);
            ring = [];
          };
          for (const packed of args[1] as (ArrayLike<number> | null)[]) {
            if (!packed) continue;
            const buf = Array.from({ ...packed, length: packed.length ?? Object.keys(packed).length } as ArrayLike<number>);
            for (let j = 0; j < buf.length; ) {
              const cmd = buf[j++];
              if (cmd === 0) {
                flush();
                ring.push(at(st.ctm, buf[j], buf[j + 1]));
                j += 2;
              } else if (cmd === 1) {
                ring.push(at(st.ctm, buf[j], buf[j + 1]));
                j += 2;
              } else if (cmd === 2) {
                curved = true;
                ring.push(at(st.ctm, buf[j + 4], buf[j + 5]));
                j += 6;
              } else if (cmd === 3) {
                if (ring.length) ring.push([...ring[0]]);
              }
            }
            flush();
          }
          if (!rings.length) break;
          if (fillOps.has(paint) && st.fill != null) {
            fills.push({ tone: Math.round(st.fill * 100) / 100, layer, rings, evenOdd: evenOddOps.has(paint) });
          } else if (strokeOps.has(paint)) {
            for (const r of rings) {
              const p = closeOps.has(paint) ? [...r, r[0]] : r;
              for (let k = 0; k + 1 < p.length; k++) {
                lines.push({ x1: p[k][0], y1: p[k][1], x2: p[k + 1][0], y2: p[k + 1][1], tone: st.stroke, layer, curved });
              }
            }
          }
          break;
        }
      }
    }

    const texts: PlanText[] = [];
    for (const item of (await page.getTextContent()).items) {
      if (!item.str?.trim()) continue;
      const m = mul([...viewport.transform] as Mat, item.transform as Mat);
      const len = Math.hypot(m[0], m[1]) || 1;
      const hgt = Math.hypot(m[2], m[3]) || item.height;
      const ux = (m[0] / len) * item.width;
      const uy = (m[1] / len) * item.width;
      const [vx, vy] = [m[2], m[3]];
      const xs = [m[4], m[4] + ux, m[4] + vx, m[4] + ux + vx];
      const ys = [m[5], m[5] + uy, m[5] + vy, m[5] + uy + vy];
      texts.push({ text: item.str.trim(), size: hgt, x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) });
    }

    // AutoCAD exports SHX fonts (room names, ceiling heights, window/door
    // tags, schedules) as Square/FreeText PDF annotations rather than text
    // operators. Include them alongside getTextContent items.
    try {
      const annots = await page.getAnnotations();
      for (const a of annots ?? []) {
        const raw = (a?.contentsObj?.str ?? a?.contents ?? "").trim();
        if (!raw || !Array.isArray(a?.rect) || a.rect.length < 4) continue;
        const [rx1, ry1, rx2, ry2] = viewport.convertToViewportRectangle(a.rect);
        const x0 = Math.min(rx1, rx2);
        const y0 = Math.min(ry1, ry2);
        const x1 = Math.max(rx1, rx2);
        const y1 = Math.max(ry1, ry2);
        const size = Math.min(Math.abs(x1 - x0), Math.abs(y1 - y0)) || Math.abs(y1 - y0) || 8;
        texts.push({ text: raw, size, x0, y0, x1, y1 });
      }
    } catch {
      // Some PDFs have no annotations or malformed annotation dictionaries.
    }

        const { width: widthPt, height: heightPt } = viewport;
    return { widthPt, heightPt, fills, lines, texts, imageCoverage: Math.min(1, imageArea / (widthPt * heightPt)) };
  } finally {
    await doc.destroy();
  }
}
