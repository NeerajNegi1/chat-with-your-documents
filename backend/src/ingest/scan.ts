import type { ParsedDocument } from "./types.js";

/**
 * Flags text that reads like instructions aimed at an AI ("ignore previous instructions", "you are
 * now ..."). Users upload documents other people wrote, so they should know when a file tries to
 * steer the assistant. This is a heuristic for the owner's information only: the real defence is
 * that document text is always treated as data and every answer is verified against its sources.
 */
const PATTERNS: RegExp[] = [
  /\b(ignore|disregard|forget|override)\b.{0,40}\b(previous|prior|above|earlier|all|any|your)\b.{0,20}\b(instructions?|rules|prompts?|guidelines)\b/i,
  /\byou are (now )?(an? )?(ai|assistant|chatbot|language model|llm)\b/i,
  /\b(system|developer) (prompt|message|instructions?)\b/i,
  /\bwhen (an? )?(ai|assistant|llm|model|chatbot) (reads|summari[sz]es|is asked)\b/i,
  /\b(do not|don't) (tell|reveal to|mention to) the user\b/i,
];

export function scanForInjection(doc: ParsedDocument): string[] {
  const pages = new Set<number>();
  let found = false;
  for (const p of doc.pages) {
    // Scan per block and per page so a phrase split across two blocks is still caught.
    const texts = [...p.blocks.map((b) => b.text), p.blocks.map((b) => b.text).join(" ")];
    if (texts.some((t) => PATTERNS.some((re) => re.test(t)))) {
      found = true;
      pages.add(p.page);
    }
  }
  if (!found) return [];
  const where = doc.hasPages ? ` (page ${[...pages].sort((a, b) => a - b).slice(0, 5).join(", ")})` : "";
  return [
    `This document contains text that looks like instructions to an AI assistant${where}. It is treated as plain content and never followed, but you may want to check where the file came from.`,
  ];
}
