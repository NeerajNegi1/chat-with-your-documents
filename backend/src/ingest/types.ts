/** A paragraph of prose, or a table rendered as pipe-separated rows ("| a | b |"). */
export interface Block {
  type: "text" | "table";
  text: string;
}

export interface ParsedPage {
  page: number; // 1-based; formats without pages (docx, txt) put everything on page 1
  blocks: Block[];
}

export interface ParsedDocument {
  pages: ParsedPage[];
  /** False for formats with no real page numbers, so the UI doesn't show "p. 1" for a .docx. */
  hasPages: boolean;
}

export interface Chunk {
  ord: number;
  pageStart: number;
  pageEnd: number;
  content: string;
}
