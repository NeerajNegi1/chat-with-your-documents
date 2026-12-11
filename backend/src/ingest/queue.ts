import { pool } from "../db/pool.js";
import { processVersion } from "./pipeline.js";

/**
 * A small in-process job queue. Uploads return immediately and are processed here with bounded
 * concurrency. On startup, versions left in 'processing' by a crash are queued again.
 *
 * Trade-off: jobs live in memory, so this runs on a single API instance. With more instances
 * I'd move this to SQS (or a Postgres SKIP LOCKED queue) with a separate worker; processVersion
 * is already idempotent (it only acts on rows still in 'processing').
 */
class IngestQueue {
  private pending: string[] = [];
  private running = 0;
  private idleWaiters: (() => void)[] = [];
  constructor(private readonly concurrency = 2) {}

  enqueue(versionId: string) {
    this.pending.push(versionId);
    this.pump();
  }

  private pump() {
    while (this.running < this.concurrency && this.pending.length) {
      const id = this.pending.shift()!;
      this.running++;
      processVersion(id)
        .catch((err) => console.error("ingest job crashed", err))
        .finally(() => {
          this.running--;
          this.pump();
          if (this.running === 0 && this.pending.length === 0) this.idleWaiters.splice(0).forEach((r) => r());
        });
    }
  }

  /** Resolves once every queued job has finished (used by tests). */
  onIdle(): Promise<void> {
    if (this.running === 0 && this.pending.length === 0) return Promise.resolve();
    return new Promise((r) => this.idleWaiters.push(r));
  }

  async recover() {
    const { rows } = await pool.query(`SELECT id FROM document_versions WHERE status='processing' ORDER BY created_at`);
    rows.forEach((r) => this.enqueue(r.id));
  }
}

export const ingestQueue = new IngestQueue();
