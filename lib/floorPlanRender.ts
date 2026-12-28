// SUMMIT-REPORT-STANDARD.md Section 5.9 / 7 - the Floor Plan page must
// show the actual source drawing, never regenerated geometry. This
// renders one page of an uploaded PDF drawing to a PNG image so it can be
// embedded (as a base64 data URI) into the self-contained report HTML.
//
// SIMPLIFICATION, flagged not hidden: this renders the full page as-is -
// it does NOT crop out a competitor (e.g. Wrightsoft) title block, which
// Section 7 calls for. Building that would need either a human-driven
// crop-selection UI or automated title-block detection; both were
// deferred as a separate, larger effort. What's here is still 100% the
// real source drawing page, never approximated - just not yet cropped.
//
// Technique: Chromium's built-in PDF viewer (bundled with headless
// Chromium regardless of which launcher provides it - see lib/browser.ts)
// renders a PDF page natively when navigated to a file:// URL with a
// #page=N fragment. Verified empirically that it renders at exactly 96 CSS
// px per 72pt page-point at 100% zoom (the #zoom=page-fit open parameter is
// silently ignored) - sizing the viewport to that exact conversion, with
// the toolbar/side-panel UI hidden via #toolbar=0&navpanes=0, produces a
// clean single-page screenshot with no viewer chrome and no peek of an
// adjacent page. A data: URL was tried first and failed (net::ERR_ABORTED
// - Chromium's PDF viewer does not reliably handle data: URLs the way it
// does file:// ones), which is why this writes to a temp file first.
// NOT YET VERIFIED against @sparticuz/chromium's serverless binary
// specifically (only against the full local `puppeteer` package's bundled
// Chromium) - the PDF-viewer plugin is standard headless Chromium
// behavior, not something @sparticuz/chromium's build strips, but this is
// flagged for confirmation on the first real Vercel deploy alongside
// lib/browser.ts's own unverified-serverless note.
import { launchBrowser } from "./browser";
import { PDFDocument } from "pdf-lib";
import { writeFile, rm, mkdtemp } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";

const PDF_VIEWER_DPI = 96;
// Chromium's own practical viewport ceiling - a page larger than this
// (e.g. an oversized architectural E-size sheet) gets capped rather than
// producing a viewport Chromium may refuse or render unreliably.
const MAX_VIEWPORT_DIMENSION = 4000;

// Diagnosed 2026-08-25 against a real drawing (Schneider's construction
// set, an E-size sheet exported with a /Rotate 270 page flag): pdf-lib's
// own getSize() returns the RAW pre-rotation MediaBox dimensions, not
// what a viewer actually displays - for this file getSize() reported
// {width:1728, height:2592} (portrait) while Chromium's PDF viewer (and
// every human who opens this file) renders it landscape at 2592x1728.
// Same rotation-metadata gotcha already documented elsewhere in this
// codebase for this exact PDF library class (see
// lib/drawingExtraction.ts's Kinsela note on pre-rotation coordinates).
// Getting this wrong here doesn't just crop the screenshot - it silently
// feeds the WRONG page dimensions to anything computing a real-world
// scale from this render (lib/ductRouting.ts's derivePageScale), so it's
// corrected once, centrally, rather than trusted raw at each call site.
export function getEffectivePageSize(page: { getSize: () => { width: number; height: number }; getRotation: () => { angle: number } }): {
  width: number;
  height: number;
} {
  const raw = page.getSize();
  const angle = ((page.getRotation().angle % 360) + 360) % 360;
  return angle === 90 || angle === 270 ? { width: raw.height, height: raw.width } : raw;
}

export type NormBoxSimple = { x0: number; y0: number; x1: number; y1: number };

// Renders a high-resolution crop of one page region, for isolated OCR -
// far more reliable than reading an entire dense sheet at once (see
// lib/pdfRoomGeometry.ts's file header, and the takeoff-pipeline-v2
// task's Stage 1/2/6 "OCR one generous crop" steps). bboxNorm is
// normalized [0,1] page space, the exact convention
// lib/pdfRoomGeometry.ts's NormSegment/TextRun already use - a bbox
// derived from that module's output passes straight through.
// deviceScaleFactor (not a PDF-viewer zoom fragment - see this file's
// own header note on why "#zoom=page-fit" is unreliable) renders at
// `zoom`x pixel density while clip coordinates stay in the same CSS
// pixel space as renderPdfPageToPngDataUri's viewport - the standard
// Puppeteer way to get a sharp crop without touching the PDF viewer's
// own layout.
export type PdfPageCropRenderer = {
  /** Screenshots one more crop from the SAME already-loaded page - no
   *  new browser, no re-navigating the PDF, no re-waiting for the
   *  viewer to render. */
  renderCrop(bboxNorm: NormBoxSimple, opts?: { padNorm?: number }): Promise<string>;
  /** Always call this when done - closes the one browser and removes
   *  the one temp dir this renderer opened. */
  close(): Promise<void>;
};

// Diagnosed 2026-12-27 against a real dense sheet (Schneider): Stage 3-6
// calls renderPdfPageCropToPngDataUri once per label candidate - up to
// ~20 on this sheet's biggest open-plan region alone, 60-130+ across a
// whole sheet - and the original implementation launched a brand new
// Chromium instance, wrote a fresh temp copy of the PDF, and re-
// navigated + re-waited 1200ms EVERY single call. At that volume this
// reliably crashed Puppeteer's CDP connection or timed out a 10-minute
// test run - a real infrastructure ceiling, not a logic bug in whatever
// was calling it. The PDF and its rendered viewport are identical for
// every crop from the same page; only the clip region changes. Open
// one browser + one already-rendered page per (pdfBytes, pageNumber)
// via this function, then call renderCrop(...) as many times as
// needed - each call is just a screenshot with a different clip, no
// relaunch, no re-navigation, no re-wait. renderPdfPageCropToPngDataUri
// below is kept as a convenience wrapper for genuine one-off crops
// (Stage 2's scale-bar/dimension-check reads, one or two per sheet) -
// it is NOT what Stage 3-6's per-label OCR loop should call directly.
export async function openPdfPageCropRenderer(
  pdfBytes: Buffer,
  pageNumber: number,
  opts: { zoom?: number } = {},
): Promise<PdfPageCropRenderer> {
  const zoom = opts.zoom ?? 3;

  const pdfDoc = await PDFDocument.load(pdfBytes);
  const pageIndex = pageNumber - 1;
  if (pageIndex < 0 || pageIndex >= pdfDoc.getPageCount()) {
    throw new Error(`Page ${pageNumber} does not exist in this PDF (it has ${pdfDoc.getPageCount()} pages).`);
  }
  const { width, height } = getEffectivePageSize(pdfDoc.getPage(pageIndex));
  const viewportWidth = Math.min(Math.round((width / 72) * PDF_VIEWER_DPI), MAX_VIEWPORT_DIMENSION);
  const viewportHeight = Math.min(Math.round((height / 72) * PDF_VIEWER_DPI), MAX_VIEWPORT_DIMENSION);

  const tmpDir = await mkdtemp(join(tmpdir(), "summit-floorplan-crop-"));
  const tmpPdfPath = join(tmpDir, "drawing.pdf");
  await writeFile(tmpPdfPath, pdfBytes);

  const browser = await launchBrowser();
  const page = await browser.newPage();
  await page.setViewport({ width: viewportWidth, height: viewportHeight, deviceScaleFactor: zoom });
  await page.goto(`file://${tmpPdfPath}#toolbar=0&navpanes=0&page=${pageNumber}`, {
    waitUntil: "networkidle0",
    timeout: 30000,
  });
  await new Promise((resolve) => setTimeout(resolve, 1200));

  let closed = false;
  // Stage 3-6 OCRs several label candidates in one region via
  // Promise.all - concurrent calls into renderCrop below, all sharing
  // this ONE page. Diagnosed 2026-12-27 against a real sheet: without
  // this queue, concurrent page.screenshot() calls on the same
  // Puppeteer Page raced (CDP's Page.captureScreenshot is not safe to
  // call many-at-once on one session) and silently returned wrong/
  // corrupted crops for MANY regions at once, including ones that had
  // always read correctly before (area reconciliation against this
  // sheet's own printed totals dropped from Garage 99%/A-C 46% to
  // Garage 0%/A-C 29% with this bug present - worse than having no fix
  // at all, not just "didn't help"). The one-browser-per-crop version
  // never had this hazard because each concurrent call got its own
  // isolated page; reusing one page for real reintroduced it. Queue
  // every renderCrop call onto a single chain so only one
  // page.screenshot() is ever in flight at a time - still far cheaper
  // than relaunching a browser, since navigation/the 1200ms wait still
  // happen only once per sheet, not once per crop.
  let queue: Promise<unknown> = Promise.resolve();
  function enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const result = queue.then(fn, fn);
    queue = result.catch(() => {});
    return result;
  }

  return {
    renderCrop(bboxNorm, cropOpts = {}) {
      return enqueue(async () => {
        if (closed) throw new Error("renderCrop called after close() on this PdfPageCropRenderer");
        const pad = cropOpts.padNorm ?? 0.02;
        const clipX0 = Math.max(0, (bboxNorm.x0 - pad) * viewportWidth);
        const clipY0 = Math.max(0, (bboxNorm.y0 - pad) * viewportHeight);
        const clipX1 = Math.min(viewportWidth, (bboxNorm.x1 + pad) * viewportWidth);
        const clipY1 = Math.min(viewportHeight, (bboxNorm.y1 + pad) * viewportHeight);
        const clipWidth = Math.max(1, clipX1 - clipX0);
        const clipHeight = Math.max(1, clipY1 - clipY0);
        // captureBeyondViewport: false - Puppeteer's default (true) briefly
        // resizes the page for a clipped capture, which makes Chrome's PDF
        // viewer throw away its painted tiles and repaint. Diagnosed
        // 2026-12-27 on Schneider A3.0: the SAME crop alternated between
        // drawn and solid gray (sd 48 -> 0 -> 0 -> 48 -> 0) at every zoom
        // and any wait, so most room-label crops OCR'd as blank and rooms
        // went unnamed in the live test. Every clip here is already inside
        // the viewport, so nothing beyond it is ever needed.
        const screenshotBase64 = await page.screenshot({
          encoding: "base64",
          clip: { x: clipX0, y: clipY0, width: clipWidth, height: clipHeight },
          captureBeyondViewport: false,
        });
        return `data:image/png;base64,${screenshotBase64}`;
      });
    },
    async close() {
      if (closed) return;
      closed = true;
      await queue.catch(() => {});
      await browser.close().catch(() => {});
      await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    },
  };
}

// Vertical dimension strings are printed turned on their side, and OCR
// reads sideways text as junk ("R / ' / - / Ø" on Schneider A3.0,
// 2026-12-28). Turning the crop upright first lets it read. Architectural
// convention reads vertical dimensions from the right, so the text runs
// bottom to top and a quarter turn clockwise makes it level.
export async function rotatePngDataUri(pngDataUri: string, degrees: 90 | 180 | 270): Promise<string> {
  const { default: sharp } = await import("sharp");
  const input = Buffer.from(pngDataUri.slice(pngDataUri.indexOf(",") + 1), "base64");
  const out = await sharp(input).rotate(degrees).png().toBuffer();
  return `data:image/png;base64,${out.toString("base64")}`;
}

export async function renderPdfPageCropToPngDataUri(
  pdfBytes: Buffer,
  pageNumber: number,
  bboxNorm: NormBoxSimple,
  opts: { padNorm?: number; zoom?: number } = {},
): Promise<string> {
  const renderer = await openPdfPageCropRenderer(pdfBytes, pageNumber, { zoom: opts.zoom });
  try {
    return await renderer.renderCrop(bboxNorm, { padNorm: opts.padNorm });
  } finally {
    await renderer.close();
  }
}

export async function renderPdfPageToPngDataUri(pdfBytes: Buffer, pageNumber: number): Promise<string> {
  const pdfDoc = await PDFDocument.load(pdfBytes);
  const pageIndex = pageNumber - 1;
  if (pageIndex < 0 || pageIndex >= pdfDoc.getPageCount()) {
    throw new Error(`Page ${pageNumber} does not exist in this PDF (it has ${pdfDoc.getPageCount()} pages).`);
  }
  const { width, height } = getEffectivePageSize(pdfDoc.getPage(pageIndex));
  const viewportWidth = Math.min(Math.round((width / 72) * PDF_VIEWER_DPI), MAX_VIEWPORT_DIMENSION);
  const viewportHeight = Math.min(Math.round((height / 72) * PDF_VIEWER_DPI), MAX_VIEWPORT_DIMENSION);

  const tmpDir = await mkdtemp(join(tmpdir(), "summit-floorplan-"));
  const tmpPdfPath = join(tmpDir, "drawing.pdf");
  await writeFile(tmpPdfPath, pdfBytes);

  let browser;
  try {
    browser = await launchBrowser();
    const page = await browser.newPage();
    await page.setViewport({ width: viewportWidth, height: viewportHeight });
    await page.goto(`file://${tmpPdfPath}#toolbar=0&navpanes=0&page=${pageNumber}`, {
      waitUntil: "networkidle0",
      timeout: 30000,
    });
    // The PDF viewer's own render pass isn't covered by "networkidle0"
    // (it's plugin-internal rendering, not a network event) - a short
    // fixed wait is the same accommodation Puppeteer users commonly need
    // for this viewer; verified empirically to be enough for a full page
    // to finish drawing.
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const screenshotBase64 = await page.screenshot({ encoding: "base64" });
    return `data:image/png;base64,${screenshotBase64}`;
  } finally {
    await browser?.close();
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}
