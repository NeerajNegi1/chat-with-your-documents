import { config } from "../config.js";
import { BedrockProvider } from "./bedrock.js";
import { FakeProvider } from "./fake.js";
import { OpenAIProvider } from "./openai.js";
import type { AIProvider } from "./types.js";

function create(): AIProvider {
  switch (config.AI_PROVIDER) {
    case "openai":
      return new OpenAIProvider({
        apiKey: config.OPENAI_API_KEY!,
        baseUrl: config.OPENAI_BASE_URL,
        chatModel: config.OPENAI_CHAT_MODEL,
        embedModel: config.OPENAI_EMBED_MODEL,
        dimensions: config.EMBEDDING_DIM,
      });
    case "bedrock":
      return new BedrockProvider({
        region: config.AWS_REGION,
        chatModel: config.BEDROCK_CHAT_MODEL,
        embedModel: config.BEDROCK_EMBED_MODEL,
        dimensions: config.EMBEDDING_DIM,
      });
    case "fake":
      return new FakeProvider(config.EMBEDDING_DIM);
  }
}

export const ai: AIProvider = create();
export type { AIProvider, ChatMessage } from "./types.js";
