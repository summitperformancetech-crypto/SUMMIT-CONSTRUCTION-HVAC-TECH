// Real-sheet smoke test for the rewritten Method 3 (detectDimensionLineCandidates):
// confirms the tick-mark/label geometry actually finds a healthy pool of
// candidates on a real sheet, not just synthetic data. Free - pure PDF
// vector parsing, no OCR/paid API call, so this always runs (no local
// fixture needed beyond the git-ignored cached PDF, which this test
// fetches and caches itself on first run).
import { describe, it, expect } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { existsSync, readFileSync, writeFileSync } from "fs";
import path from "node:path";
import { parsePageSegments, findTextRuns } from "../pdfRoomGeometry";
import { detectDimensionLineCandidates, MIN_DIMENSION_LINE_CANDIDATES } from "../scaleGate";

if (existsSync(".env.local")) {
  for (const line of readFileSync(".env.local", "utf8").split("\n")) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^"(.*)"$/, "$1");
  }
}

const FIXTURES = path.join(__dirname, "local-fixtures");
const PDF_PATH = path.join(FIXTURES, "schneider-22-13-construction-set.pdf");

async function loadRealPdf(): Promise<Buffer | null> {
  if (existsSync(PDF_PATH)) return readFileSync(PDF_PATH);
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return null;
  try {
    const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
    const DRAWING_ID = "39d65533-49cf-450d-826f-44edd50c4081";
    const { data: drawing } = await supabase.from("drawings").select("file_path").eq("id", DRAWING_ID).single();
    if (!drawing) return null;
    const { data: fileBlob } = await supabase.storage.from("drawings").download(drawing.file_path);
    if (!fileBlob) return null;
    const buf = Buffer.from(await fileBlob.arrayBuffer());
    writeFileSync(PDF_PATH, buf);
    return buf;
  } catch {
    return null;
  }
}

const canRun = existsSync(PDF_PATH) || (!!process.env.NEXT_PUBLIC_SUPABASE_URL && !!process.env.SUPABASE_SERVICE_ROLE_KEY);
const skipReason = canRun ? undefined : `no cached PDF at ${PDF_PATH} and no Supabase credentials to fetch one - this test only runs locally`;

describe("detectDimensionLineCandidates vs a real sheet", () => {
  it.skipIf(!canRun)(
    skipReason ?? "finds a healthy pool of real tick-validated candidates, in both directions, with no page-border false positive",
    async () => {
      const pdfBytes = await loadRealPdf();
      if (!pdfBytes) {
        console.warn("skipping: PDF fetch failed despite having credentials - see this file's loadRealPdf()");
        return;
      }
      const parsed = await parsePageSegments(pdfBytes, 6); // A3.0, 1st floor
      const textRuns = findTextRuns(parsed.segments);
      const candidates = detectDimensionLineCandidates(parsed.segments, textRuns);

      expect(candidates.length).toBeGreaterThanOrEqual(MIN_DIMENSION_LINE_CANDIDATES);
      expect(candidates.some((c) => c.axis === "h")).toBe(true);
      expect(candidates.some((c) => c.axis === "v")).toBe(true);
      // the sheet's own drawing border/frame runs edge-to-edge at ~0.86-0.97
      // of the page - never a real dimension line, must never show up here.
      expect(candidates.every((c) => c.drawnLengthNorm <= 0.7)).toBe(true);
    },
    60000,
  );
});
