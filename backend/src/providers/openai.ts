import type { AIProvider, ChatMessage } from "./types.js";

interface Options {
  apiKey: string;
  baseUrl: string;
  chatModel: string;
  embedModel: string;
  dimensions: number;
}

const EMBED_BATCH = 64;

/** Minimal OpenAI client over fetch (no SDK), with retries on rate limits and 5xx. */
export class OpenAIProvider implements AIProvider {
  readonly name = "openai";
  constructor(private readonly opts: Options) {}

  private async post<T>(path: string, body: unknown): Promise<T> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 4; attempt++) {
      const res = await fetch(`${this.opts.baseUrl}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${this.opts.apiKey}` },
        body: JSON.stringify(body),
      });
      if (res.ok) return (await res.json()) as T;
      const text = await res.text();
      lastError = new Error(`OpenAI ${path} failed: ${res.status} ${text.slice(0, 300)}`);
      if (res.status !== 429 && res.status < 500) break;
      await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
    }
    throw lastError;
  }

  async embed(texts: string[]): Promise<number[][]> {
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += EMBED_BATCH) {
      const batch = texts.slice(i, i + EMBED_BATCH);
      const res = await this.post<{ data: { index: number; embedding: number[] }[] }>("/embeddings", {
        model: this.opts.embedModel,
        input: batch,
        dimensions: this.opts.dimensions,
      });
      const sorted = [...res.data].sort((a, b) => a.index - b.index);
      out.push(...sorted.map((d) => d.embedding));
    }
    return out;
  }

  async chat(messages: ChatMessage[], opts: { json?: boolean; maxTokens?: number } = {}): Promise<string> {
    const res = await this.post<{ choices: { message: { content: string | null } }[] }>("/chat/completions", {
      model: this.opts.chatModel,
      messages,
      temperature: 0,
      max_tokens: opts.maxTokens ?? 1200,
      ...(opts.json ? { response_format: { type: "json_object" } } : {}),
    });
    return res.choices[0]?.message.content ?? "";
  }
}
