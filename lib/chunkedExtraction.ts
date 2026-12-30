import { PDFDocument } from "pdf-lib";
import {
  buildExtractionPrompt,
  buildChunkExtractionPrompt,
  buildSplitPassPrompt,
  type DrawingExtraction,
  type ExtractedEnvelope,
  type ExtractedField,
  type ExtractedFieldCertainty,
  type ExtractedRoom,
  type ExtractedSheet,
  type ExtractedWindowScheduleEntry,
  type ExtractedDoorScheduleEntry,
  type ExtractedHvacEquipmentEntry,
  type ExtractedHvacZoningEntry,
  type ExtractedSquareFootageEntry,
  type ExtractedWaterHeater,
  type KnownBuildingOrientation,
} from "./drawingExtraction";
import { formatPdfTextForPrompt, type PdfPageText } from "./pdfTextExtraction";
import { roomNameKey } from "./roomMatch";

/** Claude Sonnet 4.6 streaming output ceiling. */
export const EXTRACTION_MAX_TOKENS = 64_000;

/**
 * PDFs up to this page count run the standard single-pass extraction first
 * (preserving exact behavior on small sets like Schneider) and only fall back
 * to chunking if the model hits max_tokens. PDFs above this threshold are
 * proactively split into balanced page chunks so large sets finish reliably
 * and faster without wasting minutes on a guaranteed truncation.
 */
export const DEFAULT_CHUNK_THRESHOLD_PAGES = 10;

/** Target maximum pages per chunk when splitting a large PDF. */
export const DEFAULT_PAGES_PER_CHUNK = 5;

/** Maximum concurrent chunk requests to balance speed and API rate limits. */
export const CHUNK_CONCURRENCY = 2;

export type PageRange = {
  /** 1-based inclusive start page in the original PDF. */
  startPage: number;
  /** 1-based inclusive end page in the original PDF. */
  endPage: number;
};

export type ModelCallInput = {
  /** Base64-encoded PDF slice (or full PDF). Present when extracting a PDF. */
  pdfBase64?: string;
  /** Embedded PDF text block for the pages in scope, or null. */
  pdfTextBlock: string | null;
  /** Extraction prompt for this call. */
  prompt: string;
  /** Output token budget. */
  maxTokens: number;
};

export type ModelCallResult = {
  rawText: string;
  stopReason: string | null;
  outputTokens?: number;
};

export type ModelCaller = (input: ModelCallInput) => Promise<ModelCallResult>;

export type ChunkedExtractionOutcome =
  | {
      ok: true;
      extraction: DrawingExtraction;
      chunked: boolean;
      chunkCount: number;
    }
  | {
      ok: false;
      stopReason: string | null;
      outputTokens: number | null;
      rawResponse: string;
      errorMessage?: string;
    };

export function stripJsonFences(text: string): string {
  const trimmed = text.trim();
  const match = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return match ? match[1].trim() : trimmed;
}

/**
 * Splits `1..pageCount` into balanced contiguous 1-based inclusive page ranges
 * with at most `maxPagesPerChunk` pages each.
 */
export function planPageChunks(pageCount: number, maxPagesPerChunk = DEFAULT_PAGES_PER_CHUNK): PageRange[] {
  if (pageCount <= 0) return [];
  const cap = Math.max(1, Math.floor(maxPagesPerChunk));
  if (pageCount <= cap) return [{ startPage: 1, endPage: pageCount }];

  const numChunks = Math.ceil(pageCount / cap);
  const baseSize = Math.floor(pageCount / numChunks);
  const remainder = pageCount % numChunks;

  const chunks: PageRange[] = [];
  let cursor = 1;
  for (let i = 0; i < numChunks; i++) {
    const size = baseSize + (i < remainder ? 1 : 0);
    chunks.push({ startPage: cursor, endPage: cursor + size - 1 });
    cursor += size;
  }
  return chunks;
}

/**
 * Extracts 1-based inclusive `[startPage..endPage]` from a PDF buffer into a
 * standalone PDF buffer.
 */
export async function slicePdfPages(
  pdfBuffer: Buffer,
  startPage: number,
  endPage: number,
): Promise<Buffer> {
  const srcDoc = await PDFDocument.load(pdfBuffer, { ignoreEncryption: true });
  const total = srcDoc.getPageCount();
  const first = Math.max(1, Math.min(startPage, total));
  const last = Math.max(first, Math.min(endPage, total));

  const outDoc = await PDFDocument.create();
  const indices: number[] = [];
  for (let p = first; p <= last; p++) indices.push(p - 1);
  const copied = await outDoc.copyPages(srcDoc, indices);
  for (const page of copied) outDoc.addPage(page);
  const bytes = await outDoc.save();
  return Buffer.from(bytes);
}

/**
 * Ensures `sheets[].page_number` values returned for a sliced PDF chunk map
 * to the ORIGINAL document's 1-based page numbers. If the model numbered the
 * slice locally (`1..chunkLen`) when `chunk.startPage > 1`, deterministically
 * shifts them by `chunk.startPage - 1`.
 */
export function normalizeChunkSheetPages(
  extraction: DrawingExtraction,
  chunk: PageRange,
): DrawingExtraction {
  const sheets = extraction.sheets;
  if (!sheets || sheets.length === 0 || chunk.startPage <= 1) return extraction;

  const chunkLen = chunk.endPage - chunk.startPage + 1;
  const pageNums = sheets
    .map((s) => s.page_number)
    .filter((n): n is number => typeof n === "number" && Number.isFinite(n));

  if (pageNums.length === 0) return extraction;

  const allLocal = pageNums.every((n) => n >= 1 && n <= chunkLen);
  const anyAlreadyGlobal = pageNums.some((n) => n >= chunk.startPage && n <= chunk.endPage);
  if (!allLocal || anyAlreadyGlobal) return extraction;

  const offset = chunk.startPage - 1;
  return {
    ...extraction,
    sheets: sheets.map((s) => ({
      ...s,
      page_number: typeof s.page_number === "number" ? s.page_number + offset : s.page_number,
    })),
  };
}

const ENVELOPE_KEYS: readonly (keyof ExtractedEnvelope)[] = [
  "wall_insulation_r_value",
  "ceiling_insulation_r_value",
  "floor_insulation_r_value",
  "window_type",
  "window_count",
  "foundation_type",
  "ceiling_height_ft",
  "attic_construction_type",
  "exterior_wall_stud_size",
  "exterior_wall_stud_spacing_in",
  "exterior_wall_sheathing",
  "exterior_wall_exterior_finish",
  "duct_insulation_spec",
  "duct_minimum_diameter_in",
  "hvac_equipment_location",
];

const CERTAINTY_RANK: Record<string, number> = {
  documented: 6,
  calculated: 5,
  inferred: 4,
  unverified: 3,
  assumed: 2,
  conflict: 0,
};

function fieldRank<T>(f: ExtractedField<T>): number {
  const cert = f.certainty ? (CERTAINTY_RANK[f.certainty] ?? 1) : 1;
  const resolvedBonus = f.unresolved ? 0 : 10;
  const sourceBonus = f.source_sheet ? 1 : 0;
  return resolvedBonus + cert * 2 + sourceBonus;
}

function normalizeScalarValue(v: unknown): string {
  if (typeof v === "number") return String(v);
  return String(v).trim().toLowerCase().replace(/\s+/g, " ");
}

function mergeEnvelopeField<T>(
  candidates: Array<ExtractedField<T> | undefined>,
): ExtractedField<T> {
  const present = candidates.filter((c): c is ExtractedField<T> => c != null);
  if (present.length === 0) {
    return { value: null, unresolved: true, reason: "Not shown on drawings", source_sheet: null, certainty: null };
  }

  const valued = present.filter((c) => c.value !== null && c.value !== undefined && c.value !== "");
  if (valued.length === 0) {
    // Prefer an entry with a specific reason over a bare null.
    const withReason = present.find((c) => c.reason && c.reason.trim().length > 0);
    return withReason ?? present[0];
  }

  // Group valued candidates by normalized value, keeping the best representative per distinct value.
  const byVal = new Map<string, ExtractedField<T>>();
  for (const c of valued) {
    const key = normalizeScalarValue(c.value);
    const existing = byVal.get(key);
    if (!existing || fieldRank(c) > fieldRank(existing)) {
      byVal.set(key, c);
    }
  }

  const distinct = [...byVal.values()].sort((a, b) => fieldRank(b) - fieldRank(a));
  if (distinct.length === 1) return distinct[0];

  const top = distinct[0];
  const second = distinct[1];

  // If the top candidate is explicitly documented (and resolved) while competing values
  // are lower-tier guesses/inferences, prefer the documented value.
  const topIsDocumented = top.certainty === "documented" && !top.unresolved;
  const secondIsDocumented = second.certainty === "documented" && !second.unresolved;
  if (topIsDocumented && !secondIsDocumented) {
    return top;
  }

  // Genuine disagreement between peer candidates across chunks: flag as conflict.
  const summary = distinct
    .map((d) => `"${String(d.value)}"${d.source_sheet ? ` (${d.source_sheet})` : ""}`)
    .join(" vs ");
  return {
    value: top.value,
    unresolved: true,
    reason: `Conflicting values across sheets: ${summary}`,
    source_sheet: top.source_sheet ?? null,
    certainty: "conflict" as ExtractedFieldCertainty,
  };
}

function sheetCompleteness(s: ExtractedSheet): number {
  let score = 0;
  if (s.classification && s.classification !== "other") score += 4;
  if (s.sheetNumber) score += 2;
  if (s.sheetTitle) score += 2;
  if (s.printed_scale_text) score += 2;
  if (s.ceiling_insulation_callout_text) score += 1;
  return score;
}

function roomCompleteness(r: ExtractedRoom): number {
  let score = 0;
  if (r.floor_area_sqft != null) score += 3;
  if (r.ceiling_height_ft != null) score += 2;
  if (r.room_label_text) score += 2;
  if (r.window_count != null) score += 1;
  if (r.door_count != null) score += 1;
  if (!r.unresolved) score += 2;
  return score;
}

function normKey(s: string | null | undefined): string {
  return (s ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

function sumOptionalCounts(values: Array<number | null | undefined>): number | null {
  let sum = 0;
  let any = false;
  for (const v of values) {
    if (typeof v === "number" && Number.isFinite(v)) {
      sum += v;
      any = true;
    }
  }
  return any ? sum : null;
}

/**
 * Deterministically merges multiple page-chunk (or split-pass) extractions
 * into one complete `DrawingExtraction`.
 */
export function mergeChunkExtractions(chunks: DrawingExtraction[]): DrawingExtraction {
  if (chunks.length === 0) {
    throw new Error("mergeChunkExtractions requires at least one chunk");
  }
  if (chunks.length === 1) return chunks[0];

  // 1. Sheets: deduplicate by page_number (when present) or normalized name, sort by page_number.
  const sheetByKey = new Map<string, ExtractedSheet>();
  for (const chunk of chunks) {
    for (const s of chunk.sheets ?? []) {
      const key = s.page_number != null ? `page:${s.page_number}` : `name:${normKey(s.name)}`;
      const prev = sheetByKey.get(key);
      if (!prev || sheetCompleteness(s) > sheetCompleteness(prev)) {
        sheetByKey.set(key, s);
      }
    }
  }
  const sheets = [...sheetByKey.values()].sort(
    (a, b) => (a.page_number ?? Number.MAX_SAFE_INTEGER) - (b.page_number ?? Number.MAX_SAFE_INTEGER),
  );

  // 2. Orientation: detected wins if any chunk detected orientation.
  const detectedOrientations = chunks
    .map((c) => c.orientation)
    .filter((o) => o?.detected === true);
  let orientation: DrawingExtraction["orientation"];
  if (detectedOrientations.length > 0) {
    const descs = [
      ...new Set(
        detectedOrientations
          .map((o) => o.description?.trim())
          .filter((d): d is string => Boolean(d)),
      ),
    ];
    orientation = {
      detected: true,
      description: descs.length > 0 ? descs.join("; ").slice(0, 400) : null,
    };
  } else {
    const fallbackDesc = chunks
      .map((c) => c.orientation?.description?.trim())
      .find((d): d is string => Boolean(d));
    orientation = {
      detected: false,
      description: fallbackDesc ?? null,
    };
  }

  // 3. Building envelope: merge each of the 15 fields across chunks.
  const mergedEnvelope = {} as Record<keyof ExtractedEnvelope, ExtractedField<unknown>>;
  for (const key of ENVELOPE_KEYS) {
    mergedEnvelope[key] = mergeEnvelopeField(
      chunks.map((c) => c.building_envelope?.[key] as ExtractedField<unknown> | undefined),
    );
  }

  // 4. Rooms: concatenate across chunks, deduplicating only exact (roomNameKey, source_sheet) collisions.
  const roomByKey = new Map<string, ExtractedRoom>();
  const rooms: ExtractedRoom[] = [];
  for (const chunk of chunks) {
    for (const room of chunk.rooms ?? []) {
      const key = `${roomNameKey(room.name)}|${normKey(room.source_sheet)}`;
      const existing = roomByKey.get(key);
      if (!existing) {
        roomByKey.set(key, room);
        rooms.push(room);
      } else if (roomCompleteness(room) > roomCompleteness(existing)) {
        const idx = rooms.indexOf(existing);
        if (idx >= 0) rooms[idx] = room;
        roomByKey.set(key, room);
      }
    }
  }

  // 5. Window schedule: merge by normalized mark, summing plan/elevation tag counts across disjoint chunks.
  const winGroups = new Map<string, ExtractedWindowScheduleEntry[]>();
  for (const chunk of chunks) {
    for (const entry of chunk.window_schedule ?? []) {
      const key = normKey(entry.mark).toUpperCase();
      if (!key) continue;
      const list = winGroups.get(key) ?? [];
      list.push(entry);
      winGroups.set(key, list);
    }
  }
  const window_schedule: ExtractedWindowScheduleEntry[] = [];
  for (const entries of winGroups.values()) {
    const primary =
      entries.find((e) => e.size != null || e.quantity != null) ?? entries[0];
    window_schedule.push({
      mark: primary.mark,
      size: primary.size ?? entries.find((e) => e.size != null)?.size ?? null,
      description: primary.description ?? entries.find((e) => e.description != null)?.description ?? null,
      quantity: primary.quantity ?? entries.find((e) => e.quantity != null)?.quantity ?? null,
      plan_tag_count: sumOptionalCounts(entries.map((e) => e.plan_tag_count)),
      elevation_tag_count: sumOptionalCounts(entries.map((e) => e.elevation_tag_count)),
      unresolved: entries.every((e) => e.unresolved),
      reason: primary.reason ?? entries.find((e) => e.reason != null)?.reason ?? null,
    });
  }

  // 6. Door schedule: merge by normalized mark, summing plan_tag_count across disjoint chunks.
  const doorGroups = new Map<string, ExtractedDoorScheduleEntry[]>();
  for (const chunk of chunks) {
    for (const entry of chunk.door_schedule ?? []) {
      const key = normKey(entry.mark).toUpperCase();
      if (!key) continue;
      const list = doorGroups.get(key) ?? [];
      list.push(entry);
      doorGroups.set(key, list);
    }
  }
  const door_schedule: ExtractedDoorScheduleEntry[] = [];
  for (const entries of doorGroups.values()) {
    const primary =
      entries.find((e) => e.size != null || e.quantity != null) ?? entries[0];
    door_schedule.push({
      mark: primary.mark,
      size: primary.size ?? entries.find((e) => e.size != null)?.size ?? null,
      description: primary.description ?? entries.find((e) => e.description != null)?.description ?? null,
      quantity: primary.quantity ?? entries.find((e) => e.quantity != null)?.quantity ?? null,
      plan_tag_count: sumOptionalCounts(entries.map((e) => e.plan_tag_count)),
      unresolved: entries.every((e) => e.unresolved),
      reason: primary.reason ?? entries.find((e) => e.reason != null)?.reason ?? null,
    });
  }

  // 7. HVAC equipment, zoning, square footage summary, water heaters, revisionConcern.
  const hvacEquipMap = new Map<string, ExtractedHvacEquipmentEntry>();
  for (const chunk of chunks) {
    for (const e of chunk.hvac_equipment ?? []) {
      const k = normKey(e.label);
      if (!k) continue;
      const prev = hvacEquipMap.get(k);
      if (!prev || (e.tonnage != null && prev.tonnage == null)) hvacEquipMap.set(k, e);
    }
  }

  const hvacZoneMap = new Map<string, ExtractedHvacZoningEntry>();
  for (const chunk of chunks) {
    for (const e of chunk.hvac_zoning ?? []) {
      const k = normKey(e.label);
      if (!k) continue;
      const prev = hvacZoneMap.get(k);
      if (!prev || (e.serves_sqft != null && prev.serves_sqft == null)) hvacZoneMap.set(k, e);
    }
  }

  const sqftMap = new Map<string, ExtractedSquareFootageEntry>();
  for (const chunk of chunks) {
    for (const e of chunk.square_footage_summary ?? []) {
      const k = normKey(e.label);
      if (!k) continue;
      const prev = sqftMap.get(k);
      if (!prev || (e.sqft != null && prev.sqft == null)) sqftMap.set(k, e);
    }
  }

  const whMap = new Map<string, ExtractedWaterHeater>();
  for (const chunk of chunks) {
    for (const wh of chunk.water_heaters ?? []) {
      const k = `${wh.type ?? ""}|${normKey(wh.fuel)}|${wh.location ?? ""}`;
      if (!whMap.has(k)) whMap.set(k, wh);
    }
  }
  const allWaterHeaters = [...whMap.values()];
  const nonEmptyWaterHeaters = allWaterHeaters.filter(
    (w) => w.type != null || w.fuel != null || w.location != null,
  );
  const water_heaters = nonEmptyWaterHeaters.length > 0 ? nonEmptyWaterHeaters : allWaterHeaters;

  const concerns = [
    ...new Set(
      chunks
        .map((c) => c.revisionConcern?.trim())
        .filter((s): s is string => Boolean(s)),
    ),
  ];

  return {
    orientation,
    sheets,
    building_envelope: mergedEnvelope as ExtractedEnvelope,
    rooms,
    window_schedule,
    door_schedule,
    hvac_equipment: [...hvacEquipMap.values()],
    hvac_zoning: [...hvacZoneMap.values()],
    square_footage_summary: [...sqftMap.values()],
    water_heaters,
    revisionConcern: concerns.length > 0 ? concerns.join("; ") : null,
  };
}


/**
 * Returns sorted 1-based page numbers in `1..pageCount` that do not have a
 * corresponding entry in `extraction.sheets`.
 */
export function findMissingPageNumbers(
  extraction: DrawingExtraction,
  pageCount: number,
): number[] {
  if (pageCount <= 0) return [];
  const covered = new Set<number>();
  for (const sheet of extraction.sheets ?? []) {
    if (
      typeof sheet.page_number === "number" &&
      Number.isInteger(sheet.page_number) &&
      sheet.page_number >= 1 &&
      sheet.page_number <= pageCount
    ) {
      covered.add(sheet.page_number);
    }
  }
  const missing: number[] = [];
  for (let p = 1; p <= pageCount; p++) {
    if (!covered.has(p)) missing.push(p);
  }
  return missing;
}

/**
 * Groups sorted page numbers into contiguous inclusive ranges capped at `maxSpan` pages each.
 */
export function groupPagesIntoRanges(pages: number[], maxSpan: number): PageRange[] {
  if (pages.length === 0) return [];
  const cap = Math.max(1, Math.floor(maxSpan));
  const sorted = [...new Set(pages)].sort((a, b) => a - b);
  const ranges: PageRange[] = [];
  let start = sorted[0];
  let prev = sorted[0];
  for (let i = 1; i < sorted.length; i++) {
    const p = sorted[i];
    if (p === prev + 1 && p - start + 1 <= cap) {
      prev = p;
    } else {
      ranges.push({ startPage: start, endPage: prev });
      start = p;
      prev = p;
    }
  }
  ranges.push({ startPage: start, endPage: prev });
  return ranges;
}

function tryParseExtraction(rawText: string): DrawingExtraction | null {
  try {
    const parsed = JSON.parse(stripJsonFences(rawText));
    if (!parsed || typeof parsed !== "object") return null;
    if (!Array.isArray(parsed.rooms)) parsed.rooms = [];
    if (!parsed.orientation || typeof parsed.orientation !== "object") {
      parsed.orientation = { detected: false, description: null };
    }
    if (!parsed.building_envelope || typeof parsed.building_envelope !== "object") {
      parsed.building_envelope = {};
    }
    return parsed as DrawingExtraction;
  } catch {
    return null;
  }
}

async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIdx = 0;

  async function runOne() {
    while (true) {
      const idx = nextIdx++;
      if (idx >= items.length) return;
      results[idx] = await worker(items[idx], idx);
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => runOne());
  await Promise.all(workers);
  return results;
}

/**
 * Orchestrates drawing extraction with automatic chunking and truncation fallback:
 * - Single-image uploads or small PDFs (`pageCount <= chunkThresholdPages`) run one
 *   pass first at `EXTRACTION_MAX_TOKENS`. If that response hits `max_tokens`,
 *   it automatically falls back to chunking (for multi-page PDFs) or a 2-pass
 *   metadata/rooms split (for single-page PDFs / images).
 * - Large PDFs (`pageCount > chunkThresholdPages`) proactively split into balanced
 *   page chunks (e.g. <= 5 pages each), slice the PDF and embedded text layer per
 *   chunk, run up to `CHUNK_CONCURRENCY` chunks in parallel, recursively halve any
 *   chunk that still hits `max_tokens`, and merge deterministically.
 */
export async function extractDrawingWithChunking(params: {
  fileBuffer: Buffer;
  isPdf: boolean;
  pageCount: number;
  pdfPageTexts: PdfPageText[];
  knownOrientation: KnownBuildingOrientation | null;
  callModel: ModelCaller;
  chunkThresholdPages?: number;
  pagesPerChunk?: number;
  maxTokens?: number;
  concurrency?: number;
}): Promise<ChunkedExtractionOutcome> {
  const {
    fileBuffer,
    isPdf,
    pageCount,
    pdfPageTexts,
    knownOrientation,
    callModel,
    chunkThresholdPages = DEFAULT_CHUNK_THRESHOLD_PAGES,
    pagesPerChunk = DEFAULT_PAGES_PER_CHUNK,
    maxTokens = EXTRACTION_MAX_TOKENS,
    concurrency = CHUNK_CONCURRENCY,
  } = params;

  const fullPdfBase64 = isPdf ? fileBuffer.toString("base64") : undefined;

  async function runSplitPass(
    pdfBase64: string | undefined,
    pdfTextBlock: string | null,
    chunk?: PageRange & { totalPages: number },
  ): Promise<ChunkedExtractionOutcome> {
    const [metaRes, roomsRes] = await Promise.all([
      callModel({
        pdfBase64,
        pdfTextBlock,
        prompt: buildSplitPassPrompt(knownOrientation, "metadata", chunk),
        maxTokens,
      }),
      callModel({
        pdfBase64,
        pdfTextBlock,
        prompt: buildSplitPassPrompt(knownOrientation, "rooms", chunk),
        maxTokens,
      }),
    ]);

    const metaParsed = tryParseExtraction(metaRes.rawText);
    if (!metaParsed) {
      return {
        ok: false,
        stopReason: metaRes.stopReason,
        outputTokens: metaRes.outputTokens ?? null,
        rawResponse: metaRes.rawText,
      };
    }
    const roomsParsed = tryParseExtraction(roomsRes.rawText);
    if (!roomsParsed) {
      return {
        ok: false,
        stopReason: roomsRes.stopReason,
        outputTokens: roomsRes.outputTokens ?? null,
        rawResponse: roomsRes.rawText,
      };
    }

    const merged: DrawingExtraction = {
      ...metaParsed,
      rooms: roomsParsed.rooms ?? [],
    };
    const normalized = chunk ? normalizeChunkSheetPages(merged, chunk) : merged;
    return { ok: true, extraction: normalized, chunked: true, chunkCount: 2 };
  }

  async function extractPdfChunk(range: PageRange): Promise<ChunkedExtractionOutcome> {
    const sliceBuf =
      range.startPage === 1 && range.endPage === pageCount
        ? fileBuffer
        : await slicePdfPages(fileBuffer, range.startPage, range.endPage);
    const sliceBase64 = sliceBuf.toString("base64");
    const sliceTexts = pdfPageTexts.filter(
      (p) => p.pageNumber >= range.startPage && p.pageNumber <= range.endPage,
    );
    const sliceTextBlock = formatPdfTextForPrompt(sliceTexts);
    const prompt = buildChunkExtractionPrompt(knownOrientation, {
      startPage: range.startPage,
      endPage: range.endPage,
      totalPages: pageCount,
    });

    const res = await callModel({
      pdfBase64: sliceBase64,
      pdfTextBlock: sliceTextBlock,
      prompt,
      maxTokens,
    });

    const parsed = tryParseExtraction(res.rawText);
    if (parsed && res.stopReason !== "max_tokens") {
      return {
        ok: true,
        extraction: normalizeChunkSheetPages(parsed, range),
        chunked: true,
        chunkCount: 1,
      };
    }

    // Truncated (or unparseable due to max_tokens): split chunk in half if multi-page,
    // or fall back to 2-pass metadata/rooms split if down to a single page.
    if (res.stopReason === "max_tokens") {
      if (range.endPage > range.startPage) {
        const mid = Math.floor((range.startPage + range.endPage) / 2);
        const left = await extractPdfChunk({ startPage: range.startPage, endPage: mid });
        if (!left.ok) return left;
        const right = await extractPdfChunk({ startPage: mid + 1, endPage: range.endPage });
        if (!right.ok) return right;
        return {
          ok: true,
          extraction: mergeChunkExtractions([left.extraction, right.extraction]),
          chunked: true,
          chunkCount: left.chunkCount + right.chunkCount,
        };
      }
      return runSplitPass(sliceBase64, sliceTextBlock, {
        ...range,
        totalPages: pageCount,
      });
    }

    return {
      ok: false,
      stopReason: res.stopReason,
      outputTokens: res.outputTokens ?? null,
      rawResponse: res.rawText,
    };
  }

  async function runChunkedPdf(targetPagesPerChunk: number): Promise<ChunkedExtractionOutcome> {
    const ranges = planPageChunks(pageCount, targetPagesPerChunk);
    const outcomes = await runWithConcurrency(ranges, concurrency, (r) => extractPdfChunk(r));
    const failed = outcomes.find((o): o is Extract<ChunkedExtractionOutcome, { ok: false }> => !o.ok);
    if (failed) return failed;

    const okOutcomes = outcomes as Array<Extract<ChunkedExtractionOutcome, { ok: true }>>;
    return {
      ok: true,
      extraction: mergeChunkExtractions(okOutcomes.map((o) => o.extraction)),
      chunked: true,
      chunkCount: okOutcomes.reduce((acc, o) => acc + o.chunkCount, 0),
    };
  }

  // Verify every PDF page (1..pageCount) was read and classified; retry any
  // missing pages in targeted slices, and fail loudly if any are still missing.
  async function ensureAllPagesCovered(
    outcome: ChunkedExtractionOutcome,
  ): Promise<ChunkedExtractionOutcome> {
    if (!outcome.ok || !isPdf || pageCount <= 0) return outcome;
    const missing = findMissingPageNumbers(outcome.extraction, pageCount);
    if (missing.length === 0) return outcome;

    const retryRanges = groupPagesIntoRanges(missing, pagesPerChunk);
    const retryOutcomes = await runWithConcurrency(retryRanges, concurrency, (r) =>
      extractPdfChunk(r),
    );
    const failedRetry = retryOutcomes.find(
      (o): o is Extract<ChunkedExtractionOutcome, { ok: false }> => !o.ok,
    );
    if (failedRetry) return failedRetry;

    const okRetries = retryOutcomes as Array<Extract<ChunkedExtractionOutcome, { ok: true }>>;
    const merged = mergeChunkExtractions([
      outcome.extraction,
      ...okRetries.map((o) => o.extraction),
    ]);
    const stillMissing = findMissingPageNumbers(merged, pageCount);
    if (stillMissing.length > 0) {
      return {
        ok: false,
        stopReason: "missing_sheets",
        outputTokens: null,
        rawResponse: "",
        errorMessage: `Extraction missed ${stillMissing.length} of ${pageCount} PDF page(s): page(s) ${stillMissing.join(", ")} were not classified.`,
      };
    }

    return {
      ok: true,
      extraction: merged,
      chunked: true,
      chunkCount: outcome.chunkCount + okRetries.reduce((acc, o) => acc + o.chunkCount, 0),
    };
  }

  // Proactive chunking for large PDFs.
  if (isPdf && pageCount > chunkThresholdPages) {
    return ensureAllPagesCovered(await runChunkedPdf(pagesPerChunk));
  }

  // Standard single-pass for small PDFs and single-image uploads.
  const fullTextBlock = isPdf ? formatPdfTextForPrompt(pdfPageTexts) : null;
  const singleRes = await callModel({
    pdfBase64: fullPdfBase64,
    pdfTextBlock: fullTextBlock,
    prompt: buildExtractionPrompt(knownOrientation),
    maxTokens,
  });

  const singleParsed = tryParseExtraction(singleRes.rawText);
  if (singleParsed && singleRes.stopReason !== "max_tokens") {
    return ensureAllPagesCovered({
      ok: true,
      extraction: singleParsed,
      chunked: false,
      chunkCount: 1,
    });
  }

  // Reactive fallback on truncation: never silently fail a drawing because it exceeded max_tokens.
  if (singleRes.stopReason === "max_tokens") {
    if (isPdf && pageCount > 1) {
      const fallbackChunkSize = Math.max(1, Math.min(pagesPerChunk, Math.ceil(pageCount / 2)));
      return ensureAllPagesCovered(await runChunkedPdf(fallbackChunkSize));
    }
    return ensureAllPagesCovered(await runSplitPass(fullPdfBase64, fullTextBlock));
  }

  return {
    ok: false,
    stopReason: singleRes.stopReason,
    outputTokens: singleRes.outputTokens ?? null,
    rawResponse: singleRes.rawText,
  };
}
