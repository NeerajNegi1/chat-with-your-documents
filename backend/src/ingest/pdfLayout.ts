import type { Block } from "./types.js";

/**
 * Turns positioned text fragments from one PDF page into paragraphs and tables.
 *
 * Plain PDF text extraction loses layout: a table comes out as a stream of numbers with no idea
 * which column they belong to, and retrieval over that is close to useless. Here we rebuild lines
 * from y-coordinates, split a line into cells wherever there is a wide horizontal gap, and treat
 * runs of two or more multi-cell lines as a table. Tables are emitted as "| a | b |" rows so the
 * chunker can keep rows whole and repeat the header row, and the model can read them.
 *
 * This is pure (no pdf.js types) so it can be unit tested with synthetic fragments.
 */
export interface TextFragment {
  str: string;
  x: number;
  y: number; // PDF space: larger y is higher on the page
  width: number;
  fontSize: number;
}

export interface Line {
  y: number;
  fontSize: number;
  cells: string[];
}

const CELL_GAP_EM = 1.0; // a gap wider than this many font-sizes starts a new cell (word spaces are ~0.25em)
const SPACE_GAP_EM = 0.12;

export function fragmentsToLines(fragments: TextFragment[]): Line[] {
  // pdf.js emits synthetic whitespace items that span the gap between columns. Keeping them would
  // glue every table row back into one run of text, so we drop them and use positions instead.
  const items = fragments.filter((f) => f.str.trim().length > 0);
  // Top to bottom, then left to right.
  items.sort((a, b) => b.y - a.y || a.x - b.x);

  const rows: TextFragment[][] = [];
  for (const f of items) {
    const row = rows[rows.length - 1];
    const tolerance = Math.max(2, f.fontSize * 0.45);
    if (row && Math.abs(row[0]!.y - f.y) <= tolerance) row.push(f);
    else rows.push([f]);
  }

  return rows.map((row) => {
    row.sort((a, b) => a.x - b.x);
    const fontSize = median(row.map((f) => f.fontSize)) || 10;
    const cells: string[] = [];
    let current = "";
    let prevEnd: number | null = null;
    for (const f of row) {
      if (prevEnd !== null) {
        const gap = f.x - prevEnd;
        if (gap > fontSize * CELL_GAP_EM) {
          cells.push(current.trim());
          current = "";
        } else if (gap > fontSize * SPACE_GAP_EM && !current.endsWith(" ") && !f.str.startsWith(" ")) {
          current += " ";
        }
      }
      current += f.str;
      prevEnd = f.x + f.width;
    }
    cells.push(current.trim());
    return { y: row[0]!.y, fontSize, cells: cells.filter((c) => c.length > 0) };
  });
}

export function linesToBlocks(lines: Line[]): Block[] {
  const blocks: Block[] = [];
  let para: string[] = [];
  let table: string[][] = [];
  let prevY: number | null = null;
  let prevFont = 10;

  const flushPara = () => {
    if (para.length) blocks.push({ type: "text", text: joinWrapped(para) });
    para = [];
  };
  const flushTable = () => {
    if (table.length >= 2) {
      blocks.push({ type: "table", text: table.map((cells) => `| ${cells.join(" | ")} |`).join("\n") });
    } else if (table.length === 1) {
      // A single wide-gapped line (e.g. "Total ...... 42") reads better as text.
      para.push(table[0]!.join("  "));
    }
    table = [];
  };

  for (const line of lines) {
    const gap = prevY === null ? 0 : prevY - line.y;
    const bigGap = prevY !== null && gap > Math.max(line.fontSize, prevFont) * 1.9;
    if (line.cells.length >= 2) {
      if (table.length === 0) flushPara();
      table.push(line.cells);
    } else {
      if (table.length) flushTable();
      if (bigGap) flushPara();
      para.push(line.cells[0] ?? "");
    }
    prevY = line.y;
    prevFont = line.fontSize;
  }
  flushTable();
  flushPara();
  return blocks.filter((b) => b.text.trim().length > 0);
}

/** Joins wrapped lines, mending words hyphenated across a line break. */
function joinWrapped(lines: string[]): string {
  let out = "";
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (!out) out = line;
    else if (/[a-z]-$/.test(out) && /^[a-z]/.test(line)) out = out.slice(0, -1) + line;
    else out += " " + line;
  }
  return out;
}

function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
}

/**
 * Removes running headers/footers and bare page numbers: short lines that repeat at the top or
 * bottom of most pages add noise to every chunk and can dominate keyword search.
 */
export function stripRepeatedEdges<T>(pages: T[][], textOf: (line: T) => string, isTableRow: (line: T) => boolean = () => false): T[][] {
  if (pages.length < 3) return pages.map((p) => p.filter((l) => !isPageNumber(textOf(l))));
  const counts = new Map<string, number>();
  for (const lines of pages) {
    const edges = new Set([...lines.slice(0, 2), ...lines.slice(-2)].map((l) => normEdge(textOf(l))));
    for (const e of edges) counts.set(e, (counts.get(e) ?? 0) + 1);
  }
  const repeated = new Set([...counts].filter(([k, n]) => k && n >= Math.max(3, pages.length * 0.6)).map(([k]) => k));
  return pages.map((lines) =>
    lines.filter((l, i) => {
      const text = textOf(l);
      if (isPageNumber(text)) return false;
      const atTop = i < 2;
      const atBottom = i >= lines.length - 2;
      // A table header repeated at the top of every page is content, not a running header: keep it.
      const keepAsTableHeader = atTop && isTableRow(l);
      return !((atTop || atBottom) && !keepAsTableHeader && text.length <= 100 && repeated.has(normEdge(text)));
    }),
  );
}

function isPageNumber(line: string): boolean {
  return /^\s*(page\s*)?\d{1,4}(\s*(of|\/)\s*\d{1,4})?\s*$/i.test(line);
}
function normEdge(line: string): string {
  return line.replace(/\d+/g, "#").replace(/\s+/g, " ").trim().toLowerCase();
}
