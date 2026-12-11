import { config } from "../config.js";
import { ai } from "../providers/index.js";
import { answerMessages, condenseMessages, type PromptSource } from "./prompts.js";
import { retrieve, type RetrievedChunk } from "./retrieve.js";
import { parseModelAnswer, verifyAnswer } from "./verify.js";

export interface Citation {
  n: number;
  documentId: string;
  versionId: string;
  version: number;
  title: string;
  filename: string;
  pageStart: number | null;
  pageEnd: number | null;
  quote: string;
  excerpt: string;
}

export interface Answer {
  content: string;
  grounded: boolean;
  citations: Citation[];
  /** Closest passages shown when we refuse, so the user can judge for themselves. */
  related: Citation[];
  sourceDocumentIds: string[];
}

export interface Turn {
  role: "user" | "assistant";
  content: string;
}

export const NOT_FOUND =
  "I couldn't find an answer to that in your documents, so I'd rather not guess. Try rephrasing, or check that the right document is uploaded and finished processing.";
const UNVERIFIED =
  "I found passages that look related, but I couldn't verify an answer against them, so I'm not giving one. The closest passages are below.";

export async function answerQuestion(opts: {
  userId: string;
  question: string;
  history: Turn[];
  documentIds?: string[];
}): Promise<Answer> {
  const historyText = opts.history
    .slice(-6)
    .map((t) => `${t.role === "user" ? "User" : "Assistant"}: ${t.content.slice(0, 1200)}`)
    .join("\n");

  const searchQuery = historyText
    ? (await ai.chat(condenseMessages(historyText, opts.question), { maxTokens: 120 })).trim() || opts.question
    : opts.question;

  const [queryEmbedding] = await ai.embed([searchQuery]);
  const { chunks, bestSimilarity, keywordHits } = await retrieve({
    userId: opts.userId,
    queryEmbedding: queryEmbedding!,
    queryText: searchQuery,
    documentIds: opts.documentIds,
    topK: config.RETRIEVAL_TOP_K,
  });

  // Nothing remotely relevant: refuse without spending a model call (or giving it a chance to guess).
  if (!chunks.length || (bestSimilarity < config.MIN_SIMILARITY && keywordHits === 0)) {
    return { content: NOT_FOUND, grounded: false, citations: [], related: [], sourceDocumentIds: [] };
  }

  const sources: PromptSource[] = chunks.map((c, i) => ({
    id: i + 1,
    title: c.title,
    pages: c.hasPages ? pageLabel(c.pageStart, c.pageEnd) : null,
    content: c.content,
  }));
  const raw = await ai.chat(answerMessages(opts.question, sources, historyText), { json: true, maxTokens: 1200 });
  const model = parseModelAnswer(raw);
  const verified = model
    ? verifyAnswer(model, new Map(sources.map((s) => [s.id, s.content])))
    : { grounded: false, answer: "", trimmed: false, citations: [] };

  const related = chunks.slice(0, 3).map((c, i) => toCitation(c, i + 1, ""));
  if (!verified.grounded) {
    // The model said "not found": trust it. The model answered but nothing checked out: say so.
    const modelTriedToAnswer = model?.found === true;
    return {
      content: modelTriedToAnswer ? UNVERIFIED : NOT_FOUND,
      grounded: false,
      citations: [],
      related: modelTriedToAnswer ? related : [],
      sourceDocumentIds: modelTriedToAnswer ? unique(related.map((r) => r.documentId)) : [],
    };
  }

  const citations = verified.citations.map((c) => toCitation(chunks[c.source - 1]!, c.n, c.quote));
  return {
    content: verified.answer,
    grounded: true,
    citations,
    related: [],
    sourceDocumentIds: unique(citations.map((c) => c.documentId)),
  };
}

function toCitation(c: RetrievedChunk, n: number, quote: string): Citation {
  return {
    n,
    documentId: c.documentId,
    versionId: c.versionId,
    version: c.version,
    title: c.title,
    filename: c.filename,
    pageStart: c.hasPages ? c.pageStart : null,
    pageEnd: c.hasPages ? c.pageEnd : null,
    quote,
    excerpt: c.content.length > 1500 ? c.content.slice(0, 1500) + "…" : c.content,
  };
}

function pageLabel(a: number, b: number): string {
  return a === b ? `${a}` : `${a}-${b}`;
}

function unique<T>(xs: T[]): T[] {
  return [...new Set(xs)];
}
