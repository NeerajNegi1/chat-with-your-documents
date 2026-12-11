import { createHash } from "node:crypto";
import { Router } from "express";
import multer from "multer";
import { requireAuth, type AuthedRequest } from "../auth/auth.js";
import { config } from "../config.js";
import { pool, withTransaction } from "../db/pool.js";
import { ingestQueue } from "../ingest/queue.js";
import { detectKind, UnsupportedFileError, type FileKind } from "../ingest/parse.js";
import { deleteFile, saveFile } from "../storage.js";

export const documentsRouter = Router();
documentsRouter.use(requireAuth);

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.MAX_UPLOAD_MB * 1024 * 1024, files: 1 } });

const MIME: Record<FileKind, Record<string, string>> = {
  pdf: { ".pdf": "application/pdf" },
  docx: { ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
  text: { ".txt": "text/plain", ".md": "text/markdown" },
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const VERSION_COLS = `id, version, filename, size_bytes AS "sizeBytes", status, error, page_count AS "pageCount",
  chunk_count AS "chunkCount", summary, warnings, created_at AS "createdAt"`;

documentsRouter.get("/", async (req: AuthedRequest, res) => {
  const { rows } = await pool.query(
    `SELECT d.id, d.title, d.created_at AS "createdAt", d.updated_at AS "updatedAt",
            (SELECT row_to_json(x) FROM (SELECT ${VERSION_COLS} FROM document_versions WHERE id = d.current_version_id) x) AS current,
            (SELECT row_to_json(x) FROM (SELECT ${VERSION_COLS} FROM document_versions WHERE document_id = d.id ORDER BY version DESC LIMIT 1) x) AS latest
       FROM documents d WHERE d.user_id = $1 ORDER BY d.updated_at DESC`,
    [req.userId],
  );
  res.json({ documents: rows });
});

documentsRouter.get("/:id", async (req: AuthedRequest, res) => {
  const id = String(req.params.id);
  if (!UUID.test(id)) return res.status(404).json({ error: "Document not found" });
  const doc = await pool.query(
    `SELECT id, title, current_version_id AS "currentVersionId", created_at AS "createdAt" FROM documents WHERE id = $1 AND user_id = $2`,
    [id, req.userId],
  );
  if (!doc.rows[0]) return res.status(404).json({ error: "Document not found" });
  const versions = await pool.query(
    `SELECT ${VERSION_COLS} FROM document_versions WHERE document_id = $1 AND user_id = $2 ORDER BY version DESC`,
    [id, req.userId],
  );
  res.json({ document: { ...doc.rows[0], versions: versions.rows } });
});

/**
 * Upload a document, or a new version of one (replaceDocumentId).
 * Uploading a file whose name matches an existing document returns 409 SAME_NAME so the UI can
 * ask "new version, or keep both?" instead of silently creating two documents that disagree.
 */
documentsRouter.post("/", upload.single("file"), async (req: AuthedRequest, res) => {
  const file = req.file;
  if (!file) return res.status(400).json({ error: "Choose a file to upload" });
  const filename = cleanFilename(file.originalname);
  let kind: FileKind;
  try {
    kind = detectKind(filename, file.buffer);
  } catch (err) {
    if (err instanceof UnsupportedFileError) return res.status(415).json({ error: err.message });
    throw err;
  }
  const ext = filename.toLowerCase().match(/\.[a-z0-9]+$/)![0];
  const mime = MIME[kind][ext]!;
  const sha256 = createHash("sha256").update(file.buffer).digest("hex");
  const title = filename.replace(/\.[a-z0-9]+$/i, "");
  const replaceId = typeof req.body?.replaceDocumentId === "string" ? req.body.replaceDocumentId : undefined;
  const keepBoth = req.body?.keepBoth === "true";
  const userId = req.userId!;

  const result = await withTransaction(async (client) => {
    let documentId: string;
    if (replaceId) {
      if (!UUID.test(replaceId)) return { status: 404, body: { error: "Document not found" } };
      const doc = await client.query(
        `SELECT d.id, v.sha256 FROM documents d LEFT JOIN document_versions v ON v.id = d.current_version_id
          WHERE d.id = $1 AND d.user_id = $2 FOR UPDATE OF d`,
        [replaceId, userId],
      );
      if (!doc.rows[0]) return { status: 404, body: { error: "Document not found" } };
      if (doc.rows[0].sha256 === sha256) {
        return { status: 409, body: { code: "SAME_FILE", error: "This file is identical to the current version." } };
      }
      documentId = replaceId;
    } else {
      const dup = await client.query(
        `SELECT d.id, d.title FROM documents d JOIN document_versions v ON v.id = d.current_version_id
          WHERE d.user_id = $1 AND v.sha256 = $2 LIMIT 1`,
        [userId, sha256],
      );
      if (dup.rows[0]) {
        return {
          status: 409,
          body: { code: "DUPLICATE", documentId: dup.rows[0].id, error: `You already uploaded this file as "${dup.rows[0].title}".` },
        };
      }
      if (!keepBoth) {
        const same = await client.query(`SELECT id, title FROM documents WHERE user_id = $1 AND lower(title) = lower($2) LIMIT 1`, [
          userId,
          title,
        ]);
        if (same.rows[0]) {
          return {
            status: 409,
            body: {
              code: "SAME_NAME",
              documentId: same.rows[0].id,
              error: `You already have a document called "${same.rows[0].title}". Upload this as its new version?`,
            },
          };
        }
      }
      const created = await client.query(`INSERT INTO documents (user_id, title) VALUES ($1, $2) RETURNING id`, [userId, title]);
      documentId = created.rows[0].id;
    }

    const next = await client.query(`SELECT coalesce(max(version), 0) + 1 AS v FROM document_versions WHERE document_id = $1`, [documentId]);
    const version = await client.query(
      `INSERT INTO document_versions (document_id, user_id, version, filename, mime_type, size_bytes, sha256, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'processing') RETURNING id, version`,
      [documentId, userId, next.rows[0].v, filename, mime, file.size, sha256],
    );
    const versionId = version.rows[0].id as string;
    const storagePath = await saveFile(userId, versionId, ext, file.buffer);
    await client.query(`UPDATE document_versions SET storage_path = $2 WHERE id = $1`, [versionId, storagePath]);
    await client.query(`UPDATE documents SET updated_at = now() WHERE id = $1`, [documentId]);
    return { status: 202, body: { documentId, versionId, version: version.rows[0].version }, versionId, storagePath };
  });

  if ("versionId" in result && result.versionId) ingestQueue.enqueue(result.versionId);
  res.status(result.status).json(result.body);
});

/**
 * Hard delete. Rows cascade (versions, chunks), stored files are removed, and any assistant answer
 * that drew on this document is blanked, because answers and quotes are derived from its content.
 */
documentsRouter.delete("/:id", async (req: AuthedRequest, res) => {
  const id = String(req.params.id);
  if (!UUID.test(id)) return res.status(404).json({ error: "Document not found" });
  const paths = await withTransaction(async (client) => {
    const doc = await client.query(`SELECT id FROM documents WHERE id = $1 AND user_id = $2 FOR UPDATE`, [id, req.userId]);
    if (!doc.rows[0]) return null;
    const files = await client.query(`SELECT storage_path FROM document_versions WHERE document_id = $1`, [id]);
    await client.query(
      `UPDATE messages
          SET content = $3, citations = '[]'::jsonb, related = '[]'::jsonb, grounded = NULL, source_document_ids = '{}'
        WHERE user_id = $1 AND $2 = ANY(source_document_ids)`,
      [req.userId, id, "This answer was removed because a document it was based on has been deleted."],
    );
    await client.query(`DELETE FROM documents WHERE id = $1`, [id]);
    return files.rows.map((r) => r.storage_path as string | null);
  });
  if (paths === null) return res.status(404).json({ error: "Document not found" });
  await Promise.all(paths.map((p) => deleteFile(p)));
  res.status(204).end();
});

function cleanFilename(name: string): string {
  // multer decodes multipart filenames as latin1; recover UTF-8 names like "Résumé.pdf".
  const decoded = Buffer.from(name, "latin1").toString("utf8");
  const base = decoded.split(/[\\/]/).pop() ?? "document";
  return base.replace(/[\u0000-\u001f]/g, "").trim().slice(-200) || "document";
}
