import {
  BedrockRuntimeClient,
  ConverseCommand,
  InvokeModelCommand,
  type Message,
} from "@aws-sdk/client-bedrock-runtime";
import type { AIProvider, ChatMessage } from "./types.js";

interface Options {
  region: string;
  chatModel: string;
  embedModel: string;
  dimensions: number;
}

/**
 * Amazon Bedrock: Titan Text Embeddings v2 for vectors, the Converse API for chat.
 * Credentials come from the standard AWS chain (env vars, profile or instance role).
 */
export class BedrockProvider implements AIProvider {
  readonly name = "bedrock";
  private readonly client: BedrockRuntimeClient;
  constructor(private readonly opts: Options) {
    this.client = new BedrockRuntimeClient({ region: opts.region });
  }

  async embed(texts: string[]): Promise<number[][]> {
    // Titan v2 embeds one text per request; run a few in parallel.
    const out: number[][] = new Array(texts.length);
    const concurrency = 4;
    let next = 0;
    const worker = async () => {
      while (next < texts.length) {
        const i = next++;
        const res = await this.client.send(
          new InvokeModelCommand({
            modelId: this.opts.embedModel,
            contentType: "application/json",
            accept: "application/json",
            body: JSON.stringify({ inputText: texts[i]!.slice(0, 40000), dimensions: this.opts.dimensions, normalize: true }),
          }),
        );
        const parsed = JSON.parse(new TextDecoder().decode(res.body)) as { embedding: number[] };
        out[i] = parsed.embedding;
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, texts.length) }, worker));
    return out;
  }

  async chat(messages: ChatMessage[], opts: { json?: boolean; maxTokens?: number } = {}): Promise<string> {
    const system = messages.filter((m) => m.role === "system").map((m) => ({ text: m.content }));
    const convo: Message[] = messages
      .filter((m) => m.role !== "system")
      .map((m) => ({ role: m.role as "user" | "assistant", content: [{ text: m.content }] }));
    if (opts.json) system.push({ text: "Reply with a single JSON object and nothing else." });
    const res = await this.client.send(
      new ConverseCommand({
        modelId: this.opts.chatModel,
        system,
        messages: convo,
        inferenceConfig: { temperature: 0, maxTokens: opts.maxTokens ?? 1200 },
      }),
    );
    const blocks = res.output?.message?.content ?? [];
    return blocks.map((b) => ("text" in b ? b.text : "")).join("");
  }
}
