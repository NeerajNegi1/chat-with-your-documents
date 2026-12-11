import type { Block, Chunk, ParsedPage } from "./types.js";

export interface ChunkOptions {
  maxChars: number; // ~ 4 chars per token, so 1200 chars is roughly 300 tokens
  overlapChars: number; // short trailing paragraph carried into the next chunk for context
}

const DEFAULTS: ChunkOptions = { maxChars: 1200, overlapChars: 300 };

interface PagedBlock extends Block {
  page: number;
}

/**
 * Packs blocks into chunks of up to maxChars while respecting structure:
 * - a table row is never split; a long table is split by rows and every part repeats the header
 *   row, so a chunk holding row 40 still says what each column means;
 * - a long paragraph is split on sentence boundaries;
 * - each chunk records the pages it spans, which is what citations point to.
 */
export function chunkPages(pages: ParsedPage[], opts: Partial<ChunkOptions> = {}): Chunk[] {
  const o = { ...DEFAULTS, ...opts };
  const blocks: PagedBlock[] = pages.flatMap((p) =>
    p.blocks.flatMap((b) => splitBlock(b, o.maxChars).map((part) => ({ ...part, page: p.page }))),
  );

  const chunks: Chunk[] = [];
  let current: PagedBlock[] = [];
  let size = 0;
  let fresh = 0; // blocks added since the last flush (excludes the carried overlap)

  const flush = () => {
    if (!current.length) return;
    chunks.push({
      ord: chunks.length,
      pageStart: current[0]!.page,
      pageEnd: current[current.length - 1]!.page,
      content: current.map((b) => b.text).join("\n\n"),
    });
    const last = current[current.length - 1]!;
    const carry = last.type === "text" && last.text.length <= o.overlapChars && current.length > 1;
    current = carry ? [last] : [];
    size = carry ? last.text.length : 0;
    fresh = 0;
  };

  for (const b of blocks) {
    const newPage = current.length > 0 && b.page !== current[current.length - 1]!.page;
    // Prefer to break at page boundaries once a chunk has some substance: tighter page citations.
    if ((size + b.text.length + 2 > o.maxChars || (newPage && size > o.maxChars * 0.5)) && current.length) flush();
    current.push(b);
    size += b.text.length + 2;
    fresh++;
  }
  // Don't emit a trailing chunk that is only the overlap we already included.
  if (fresh > 0) flush();
  return chunks;
}

function splitBlock(b: Block, max: number): Block[] {
  if (b.text.length <= max) return [b];
  return b.type === "table" ? splitTable(b.text, max) : splitProse(b.text, max);
}

function splitTable(text: string, max: number): Block[] {
  const [header, ...rows] = text.split("\n");
  const parts: Block[] = [];
  let rowsInPart: string[] = [];
  let size = header!.length;
  for (const row of rows) {
    if (size + row.length + 1 > max && rowsInPart.length) {
      parts.push({ type: "table", text: [header, ...rowsInPart].join("\n") });
      rowsInPart = [];
      size = header!.length;
    }
    rowsInPart.push(row.length > max ? row.slice(0, max) : row);
    size += row.length + 1;
  }
  if (rowsInPart.length || !parts.length) parts.push({ type: "table", text: [header, ...rowsInPart].join("\n") });
  return parts;
}

function splitProse(text: string, max: number): Block[] {
  const sentences = text.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) ?? [text];
  const parts: Block[] = [];
  let buf = "";
  for (const s of sentences) {
    if (buf.length + s.length > max && buf) {
      parts.push({ type: "text", text: buf.trim() });
      buf = "";
    }
    // A single "sentence" longer than max (e.g. no punctuation) is hard-wrapped.
    for (let i = 0; i < s.length; i += max) {
      const piece = s.slice(i, i + max);
      if (buf.length + piece.length > max && buf) {
        parts.push({ type: "text", text: buf.trim() });
        buf = "";
      }
      buf += piece;
    }
  }
  if (buf.trim()) parts.push({ type: "text", text: buf.trim() });
  return parts;
}
