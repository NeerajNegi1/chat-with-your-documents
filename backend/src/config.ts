import { z } from "zod";

/**
 * All configuration comes from environment variables, validated once at startup.
 * Secrets (JWT secret, API keys) are never committed; see ../.env.example.
 */
const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().default(4000),
  DATABASE_URL: z.string().default("postgresql://docchat:docchat@localhost:5432/docchat"),
  JWT_SECRET: z.string().min(16, "JWT_SECRET must be at least 16 characters"),
  UPLOAD_DIR: z.string().default("./data/uploads"),
  MAX_UPLOAD_MB: z.coerce.number().default(25),

  // Which model provider to use: "openai", "bedrock", or "fake" (deterministic, offline; tests only).
  AI_PROVIDER: z.enum(["openai", "bedrock", "fake"]).default("openai"),
  OPENAI_API_KEY: z.string().optional(),
  OPENAI_BASE_URL: z.string().default("https://api.openai.com/v1"),
  OPENAI_CHAT_MODEL: z.string().default("gpt-4o-mini"),
  OPENAI_EMBED_MODEL: z.string().default("text-embedding-3-small"),
  AWS_REGION: z.string().default("us-east-1"),
  BEDROCK_CHAT_MODEL: z.string().default("anthropic.claude-3-5-haiku-20241022-v1:0"),
  BEDROCK_EMBED_MODEL: z.string().default("amazon.titan-embed-text-v2:0"),

  // Must match the embedding model's output size. Changing it requires re-indexing.
  EMBEDDING_DIM: z.coerce.number().default(1536),

  // Retrieval tuning.
  RETRIEVAL_TOP_K: z.coerce.number().default(8),
  // Below this cosine similarity (and with no keyword match) we refuse without calling the model.
  MIN_SIMILARITY: z.coerce.number().default(0.2),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid configuration:\n${issues}`);
  }
  const cfg = parsed.data;
  if (cfg.AI_PROVIDER === "openai" && !cfg.OPENAI_API_KEY) {
    throw new Error("AI_PROVIDER=openai needs OPENAI_API_KEY (set it in .env)");
  }
  if (cfg.AI_PROVIDER === "bedrock" && cfg.EMBEDDING_DIM > 1024) {
    throw new Error("Titan Text Embeddings v2 supports 256, 512 or 1024 dimensions; set EMBEDDING_DIM=1024");
  }
  return cfg;
}

export const config: Config = loadConfig();
