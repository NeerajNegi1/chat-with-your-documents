import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Integration tests use a real Postgres (with pgvector) and the offline "fake" AI provider.
    env: {
      NODE_ENV: "test",
      AI_PROVIDER: "fake",
      EMBEDDING_DIM: "256",
      JWT_SECRET: "test-secret-test-secret",
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? "postgresql://docchat:docchat@localhost:5432/docchat_test",
      UPLOAD_DIR: "./.test-uploads",
      MIN_SIMILARITY: "0.05",
    },
    fileParallelism: false,
    testTimeout: 30000,
  },
});
