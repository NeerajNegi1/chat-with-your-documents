/**
 * Server-side check of the model's citations. The model is asked to back each cited source with
 * a verbatim quote; here we confirm that quote really appears in that source. Citations that fail
 * are dropped, and an answer left with no verified citation is replaced by a refusal.
 * This catches made-up quotes, citations to the wrong source, and many injected answers.
 */

export interface ModelCitation {
  source: number;
  quote: string;
}

export interface ModelAnswer {
  found: boolean;
  answer: string;
  citations: ModelCitation[];
}

export function parseModelAnswer(raw: string): ModelAnswer | null {
  const json = raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1);
  try {
    const v = JSON.parse(json);
    if (typeof v !== "object" || v === null) return null;
    return {
      found: v.found === true,
      answer: typeof v.answer === "string" ? v.answer : "",
      citations: Array.isArray(v.citations)
        ? v.citations
            .filter((c: unknown): c is ModelCitation => {
              const x = c as ModelCitation;
              return typeof x?.source === "number" && typeof x?.quote === "string";
            })
            .map((c: ModelCitation) => ({ source: c.source, quote: c.quote }))
        : [],
    };
  } catch {
    return null;
  }
}

export function normalize(s: string): string {
  return s
    .toLowerCase()
    .replace(/[‘’‛]/g, "'")
    .replace(/[“”‟]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/\|/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/\s+/g, " ")
    .trim();
}

/** True if the quote (allowing "..." elisions) appears in the source text, in order. */
export function quoteAppearsIn(quote: string, source: string): boolean {
  const hay = normalize(source);
  const parts = normalize(quote)
    .replace(/^["'\s.]+|["'\s.,;:]+$/g, "")
    .split(/\s*(?:\.\.\.|…)\s*/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (!parts.length) return false;
  // A real quote has substance; a one-word "quote" like "yes" proves nothing.
  if (parts.join(" ").split(" ").length < 3) return false;
  let from = 0;
  for (const p of parts) {
    const at = hay.indexOf(p, from);
    if (at < 0) return false;
    from = at + p.length;
  }
  return true;
}

const MARKER = /\[(\d+(?:\s*,\s*\d+)*)\]/g;

export interface VerifiedAnswer {
  grounded: boolean;
  answer: string;
  /** True when some sentences were removed because their citations didn't check out. */
  trimmed: boolean;
  /** Source ids in the order they were first cited, renumbered 1..n in `answer`. */
  citations: { source: number; quote: string; n: number }[];
}

export const TRIMMED_NOTE = "(Part of the answer was removed because I couldn't verify it against your documents.)";

/** Splits into sentences, keeping trailing markers ("... notice. [2]") with their sentence. */
function sentences(line: string): string[] {
  return line.split(/(?<=[.!?](?:\s*\[\d+(?:\s*,\s*\d+)*\])*)\s+(?=\S)/);
}

export function verifyAnswer(model: ModelAnswer, sources: Map<number, string>): VerifiedAnswer {
  const refused = { grounded: false, answer: "", trimmed: false, citations: [] };
  if (!model.found || !model.answer.trim()) return refused;

  const verified = new Map<number, string>();
  for (const c of model.citations) {
    const text = sources.get(c.source);
    if (text && !verified.has(c.source) && quoteAppearsIn(c.quote, text)) verified.set(c.source, c.quote.trim());
  }

  // Sentence by sentence: keep verified markers (renumbered in order of first use); a sentence that
  // cited sources but has none left is a claim we can't back, so it is removed, not shown uncited.
  const order: number[] = [];
  let trimmed = false;
  const lines = model.answer.split("\n").map((line) =>
    sentences(line)
      .map((sentence) => {
        let hadMarker = false;
        let kept = 0;
        const out = sentence.replace(MARKER, (_m, ids: string) => {
          hadMarker = true;
          return ids
            .split(",")
            .map((x) => Number(x.trim()))
            .filter((id) => verified.has(id))
            .map((id) => {
              kept++;
              if (!order.includes(id)) order.push(id);
              return `[${order.indexOf(id) + 1}]`;
            })
            .join("");
        });
        if (hadMarker && kept === 0) {
          trimmed = true;
          return null;
        }
        return out.replace(/\s+([.,;:])/g, "$1");
      })
      .filter((x): x is string => x !== null)
      .join(" "),
  );

  if (!order.length) return refused;
  let answer = lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  if (trimmed) answer += `\n\n${TRIMMED_NOTE}`;
  return {
    grounded: true,
    answer,
    trimmed,
    citations: order.map((id, i) => ({ source: id, quote: verified.get(id)!, n: i + 1 })),
  };
}
