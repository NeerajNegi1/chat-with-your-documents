import mammoth from "mammoth";
import { fragmentsToLines, linesToBlocks, stripRepeatedEdges, type TextFragment } from "./pdfLayout.js";
import type { Block, ParsedDocument } from "./types.js";

export type FileKind = "pdf" | "docx" | "text";

export class UnsupportedFileError extends Error {}

const EXTENSIONS: Record<string, FileKind> = { ".pdf": "pdf", ".docx": "docx", ".txt": "text", ".md": "text" };
export const ACCEPTED_EXTENSIONS = Object.keys(EXTENSIONS);

/**
 * Decides the file type from its extension AND its first bytes, so a renamed binary or a
 * script with a .pdf name is rejected before any parser touches it.
 */
export function detectKind(filename: string, buf: Buffer): FileKind {
  const ext = filename.toLowerCase().match(/\.[a-z0-9]+$/)?.[0] ?? "";
  const kind = EXTENSIONS[ext];
  if (!kind) throw new UnsupportedFileError(`Unsupported file type. Upload ${ACCEPTED_EXTENSIONS.join(", ")}.`);
  if (kind === "pdf" && buf.subarray(0, 5).toString("latin1") !== "%PDF-") {
    throw new UnsupportedFileError("This file has a .pdf name but is not a PDF.");
  }
  if (kind === "docx" && !(buf[0] === 0x50 && buf[1] === 0x4b)) {
    throw new UnsupportedFileError("This file has a .docx name but is not a Word document.");
  }
  if (kind === "text" && buf.subarray(0, 4096).includes(0)) {
    throw new UnsupportedFileError("This file looks binary, not text.");
  }
  return kind;
}

export async function parseDocument(kind: FileKind, buf: Buffer): Promise<ParsedDocument> {
  switch (kind) {
    case "pdf":
      return parsePdf(buf);
    case "docx":
      return parseDocx(buf);
    case "text":
      return parseText(buf.toString("utf8"));
  }
}

async function parsePdf(buf: Buffer): Promise<ParsedDocument> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({
    data: new Uint8Array(buf),
    useSystemFonts: false,
    disableFontFace: true,
    enableXfa: false,
    verbosity: 0,
  });
  const doc = await task.promise;
  try {
    const linesPerPage = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      const fragments: TextFragment[] = [];
      for (const item of content.items) {
        if (!("str" in item)) continue;
        const [a, b, , , x, y] = item.transform as number[];
        fragments.push({
          str: item.str,
          x: x!,
          y: y!,
          width: item.width,
          fontSize: Math.hypot(a!, b!) || item.height || 10,
        });
      }
      linesPerPage.push(fragmentsToLines(fragments));
      page.cleanup();
    }
    const cleaned = stripRepeatedEdges(linesPerPage, (l) => l.cells.join(" "), (l) => l.cells.length >= 2);
    return {
      hasPages: true,
      pages: cleaned.map((lines, i) => ({ page: i + 1, blocks: linesToBlocks(lines) })),
    };
  } finally {
    await task.destroy();
  }
}

async function parseDocx(buf: Buffer): Promise<ParsedDocument> {
  // convertToHtml keeps tables (extractRawText flattens every cell onto its own line).
  const { value: html } = await mammoth.convertToHtml({ buffer: buf });
  const blocks: Block[] = [];
  const parts = html.split(/(<table[\s\S]*?<\/table>)/g);
  for (const part of parts) {
    if (part.startsWith("<table")) {
      const rows = [...part.matchAll(/<tr[\s\S]*?<\/tr>/g)].map((r) =>
        [...r[0].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)].map((c) => htmlText(c[1]!)),
      );
      const text = rows.filter((r) => r.some(Boolean)).map((r) => `| ${r.join(" | ")} |`).join("\n");
      if (text) blocks.push({ type: "table", text });
    } else {
      for (const m of part.matchAll(/<(p|h[1-6]|li)[^>]*>([\s\S]*?)<\/\1>/g)) {
        const text = htmlText(m[2]!);
        if (text) blocks.push({ type: "text", text });
      }
    }
  }
  return { hasPages: false, pages: [{ page: 1, blocks }] };
}

function parseText(text: string): ParsedDocument {
  const blocks: Block[] = text
    .replace(/\r\n/g, "\n")
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const lines = p.split("\n");
      const isTable = lines.length >= 2 && lines.every((l) => l.trim().startsWith("|"));
      return isTable
        ? { type: "table" as const, text: lines.filter((l) => !/^\|?[\s:|-]+\|?$/.test(l.trim())).join("\n") }
        : { type: "text" as const, text: lines.map((l) => l.trim()).join(" ") };
    });
  return { hasPages: false, pages: [{ page: 1, blocks }] };
}

function htmlText(s: string): string {
  return s
    .replace(/<br\s*\/?>/g, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}
