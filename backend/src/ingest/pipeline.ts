import { readFile } from "node:fs/promises";
import { pool, toVectorLiteral, withTransaction } from "../db/pool.js";
import { ai } from "../providers/index.js";
import { summaryMessages } from "../rag/prompts.js";
import { deleteFile } from "../storage.js";
import { chunkPages } from "./chunk.js";
import { parseDocument, type FileKind } from "./parse.js";
import { scanForInjection } from "./scan.js";

const KIND_BY_MIME: Record<string, FileKind> = {
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "text/plain": "text",
  "text/markdown": "text",
};

export class IngestError extends Error {}

/**
 * Parse -> chunk -> embed -> store, then atomically make this version the live one.
 *
 * The swap is the important part for "answers must never come from the old version":
 * the old version stays searchable while the new one is processing (so there is never a
 * window with no answers), and in one transaction we point the document at the new version,
 * mark the old one superseded and delete its chunks. A failed new version leaves the old one live.
 */
export async function processVersion(versionId: string): Promise<void> {
  const { rows } = await pool.query(
    `SELECT v.id, v.version, v.document_id, v.user_id, v.mime_type, v.storage_path, d.title
       FROM document_versions v JOIN documents d ON d.id = v.document_id
      WHERE v.id = $1 AND v.status = 'processing'`,
    [versionId],
  );
  const v = rows[0];
  if (!v) return; // deleted while queued, or already processed

  try {
    const kind = KIND_BY_MIME[v.mime_type];
    if (!kind) throw new IngestError(`Unsupported type ${v.mime_type}`);
    const parsed = await parseDocument(kind, await readFile(v.storage_path));
    const chunks = chunkPages(parsed.pages);
    if (!chunks.length) {
      throw new IngestError(
        kind === "pdf"
          ? "No text found. This looks like a scanned PDF; OCR isn't supported yet."
          : "No text found in this file.",
      );
    }

    const warnings = scanForInjection(chunks, parsed.hasPages);

    // Prefix the title so a chunk like "Notice period: 60 days" still matches "contract notice period".
    const embeddings = await ai.embed(chunks.map((c) => `Document: ${v.title}\n\n${c.content}`));

    let summary: string | null = null;
    try {
      const head = chunks.slice(0, 6).map((c) => c.content).join("\n\n").slice(0, 8000);
      summary = (await ai.chat(summaryMessages(v.title, head), { maxTokens: 250 })).trim() || null;
    } catch {
      summary = null; // a missing overview shouldn't block a document from being searchable
    }

    const superseded = await withTransaction(async (client) => {
      // Lock the document row so two versions finishing together can't both become current.
      const doc = await client.query(
        `SELECT cv.version AS current_version FROM documents d
           LEFT JOIN document_versions cv ON cv.id = d.current_version_id
          WHERE d.id = $1 FOR UPDATE OF d`,
        [v.document_id],
      );
      if (!doc.rows[0]) return null; // document deleted mid-processing
      const stillWanted = await client.query(`SELECT 1 FROM document_versions WHERE id = $1 AND status = 'processing'`, [versionId]);
      if (!stillWanted.rows[0]) return null;
      // Two uploads in flight: the higher version number always wins, whichever finishes first.
      const current = doc.rows[0].current_version as number | null;
      if (current !== null && current > v.version) {
        await client.query(`UPDATE document_versions SET status='superseded', storage_path=NULL WHERE id=$1`, [versionId]);
        return null;
      }

      for (let i = 0; i < chunks.length; i += 200) {
        const batch = chunks.slice(i, i + 200);
        const values: unknown[] = [];
        const tuples = batch.map((c, j) => {
          values.push(versionId, v.document_id, v.user_id, c.ord, c.pageStart, c.pageEnd, c.content, toVectorLiteral(embeddings[i + j]!));
          const b = j * 8;
          return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},$${b + 8})`;
        });
        await client.query(
          `INSERT INTO chunks (version_id, document_id, user_id, ord, page_start, page_end, content, embedding)
           VALUES ${tuples.join(",")}`,
          values,
        );
      }

      const old = await client.query(
        `SELECT id, storage_path FROM document_versions
          WHERE document_id = $1 AND version < $2 AND status IN ('ready','processing','failed')`,
        [v.document_id, v.version],
      );
      await client.query(
        `UPDATE document_versions SET status='ready', error=NULL, page_count=$2, chunk_count=$3, summary=$4, warnings=$5 WHERE id=$1`,
        [versionId, parsed.hasPages ? parsed.pages.length : null, chunks.length, summary, warnings],
      );
      if (old.rows.length) {
        const ids = old.rows.map((r) => r.id);
        await client.query(`DELETE FROM chunks WHERE version_id = ANY($1)`, [ids]);
        await client.query(
          `UPDATE document_versions SET status='superseded', storage_path=NULL, summary=NULL WHERE id = ANY($1)`,
          [ids],
        );
      }
      await client.query(`UPDATE documents SET current_version_id=$2, updated_at=now() WHERE id=$1`, [v.document_id, versionId]);
      return old.rows.map((r) => r.storage_path as string | null);
    });

    if (superseded === null) {
      await deleteFile(v.storage_path); // nothing references this upload any more
      return;
    }
    // Old originals are only deleted after the commit, so a crash can't lose the live version.
    await Promise.all(superseded.map((p) => deleteFile(p)));
  } catch (err) {
    const message = err instanceof IngestError ? err.message : "Processing failed. Try uploading the file again.";
    if (!(err instanceof IngestError)) console.error(`ingest ${versionId} failed:`, err);
    await pool.query(`UPDATE document_versions SET status='failed', error=$2 WHERE id=$1 AND status='processing'`, [
      versionId,
      message,
    ]);
  }
}
