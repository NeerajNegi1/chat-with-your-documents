import { createApp } from "./app.js";
import { config } from "./config.js";
import { migrate } from "./db/migrate.js";
import { pool } from "./db/pool.js";
import { ingestQueue } from "./ingest/queue.js";
import { ai } from "./providers/index.js";

async function main() {
  await migrate();
  await ingestQueue.recover();
  const server = createApp().listen(config.PORT, () => {
    console.log(`API listening on :${config.PORT} (AI provider: ${ai.name})`);
  });
  const shutdown = () => {
    server.close(() => pool.end().then(() => process.exit(0)));
    setTimeout(() => process.exit(0), 10_000).unref();
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

main().catch((err) => {
  console.error("Failed to start:", err);
  process.exit(1);
});
