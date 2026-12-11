import { createHash } from "node:crypto";
import type { AIProvider, ChatMessage } from "./types.js";

/**
 * Deterministic, offline provider used by the test suite (and for running the app with no API key).
 * Embeddings are hashed bag-of-words vectors, so texts sharing words are close. The "chat" model
 * answers by quoting the first source whose text shares the most words with the question, which is
 * enough to exercise the citation and verification pipeline end to end.
 */
export class FakeProvider implements AIProvider {
  readonly name = "fake";
  constructor(private readonly dimensions: number) {}

  async embed(texts: string[]): Promise<number[][]> {
    return texts.map((t) => this.vector(t));
  }

  private vector(text: string): number[] {
    const v = new Array<number>(this.dimensions).fill(0);
    for (const word of tokens(text)) {
      const h = createHash("md5").update(word).digest();
      v[h.readUInt32BE(0) % this.dimensions]! += 1;
    }
    const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
    return v.map((x) => x / norm);
  }

  async chat(messages: ChatMessage[], opts: { json?: boolean } = {}): Promise<string> {
    const last = messages[messages.length - 1]?.content ?? "";
    if (!opts.json) return "Summary: " + last.slice(0, 200);
    const question = /<question>([\s\S]*?)<\/question>/.exec(last)?.[1] ?? last;
    const sources = [...last.matchAll(/<source id="(\d+)"[^>]*>([\s\S]*?)<\/source>/g)].map((m) => ({
      id: Number(m[1]),
      text: m[2]!.trim(),
    }));
    const q = new Set(tokens(question));
    let best: { id: number; text: string; score: number } | undefined;
    for (const s of sources) {
      const score = tokens(s.text).filter((w) => q.has(w)).length;
      if (score > 0 && (!best || score > best.score)) best = { ...s, score };
    }
    if (!best) return JSON.stringify({ found: false, answer: "", citations: [] });
    const sentence = best.text.split(/(?<=[.!?])\s+/).find((x) => tokens(x).some((w) => q.has(w))) ?? best.text;
    const quote = sentence.slice(0, 160);
    return JSON.stringify({ found: true, answer: `${quote} [${best.id}]`, citations: [{ source: best.id, quote }] });
  }
}

const STOP = new Set(["the", "a", "an", "of", "is", "are", "what", "how", "to", "in", "and", "for", "on", "does", "do", "my"]);
function tokens(s: string): string[] {
  return (s.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => !STOP.has(w));
}
