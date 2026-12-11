import { pathToFileURL } from "node:url";
import { config } from "../config.js";
import { pool } from "./pool.js";

/**
 * Schema notes
 * - Every row that holds user content carries user_id, and every query filters on it.
 * - A "document" is the logical file; each upload is a "document_version". Only the version
 *   pointed to by documents.current_version_id is searchable. Old versions keep a metadata row
 *   (for history) but their chunks and stored file are deleted when a newer version goes live.
 * - Deleting a document cascades to versions and chunks.
 * - No ANN index on embeddings on purpose: search is an exact scan over one user's chunks
 *   (filtered by user_id), which is correct under the user filter and fast at this scale.
 *   An HNSW index with a WHERE filter can silently return fewer results than asked.
 */
function migrations(dim: number): string[] {
  return [
    `CREATE EXTENSION IF NOT EXISTS vector`,
    `CREATE EXTENSION IF NOT EXISTS pgcrypto`,
    `CREATE TABLE IF NOT EXISTS users (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      email text NOT NULL UNIQUE,
      password_hash text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    )`,
    `CREATE TABLE IF NOT EXISTS documents (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title text NOT NULL,
      current_version_id uuid,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`,
    `CREATE INDEX IF NOT EXISTS documents_user_idx ON documents(user_id)`,
    `CREATE TABLE IF NOT EXISTS document_versions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      version int NOT NULL,
      filename text NOT NULL,
      mime_type text NOT NULL,
      size_bytes int NOT NULL,
      sha256 text NOT NULL,
      status text NOT NULL CHECK (status IN ('processing','ready','failed','superseded')),
      error text,
      page_count int,
      chunk_count int,
      summary text,
      warnings text[] NOT NULL DEFAULT '{}',
      storage_path text,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (document_id, version)
    )`,
    `CREATE INDEX IF NOT EXISTS versions_user_idx ON document_versions(user_id)`,
    `DO $$ BEGIN
       ALTER TABLE documents ADD CONSTRAINT documents_current_version_fk
         FOREIGN KEY (current_version_id) REFERENCES document_versions(id) ON DELETE SET NULL;
     EXCEPTION WHEN duplicate_object THEN NULL; END $$`,
    `CREATE TABLE IF NOT EXISTS chunks (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      version_id uuid NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
      document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      ord int NOT NULL,
      page_start int NOT NULL,
      page_end int NOT NULL,
      content text NOT NULL,
      tsv tsvector GENERATED ALWAYS AS (to_tsvector('english', content)) STORED,
      embedding vector(${dim}) NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS chunks_user_version_idx ON chunks(user_id, version_id)`,
    `CREATE INDEX IF NOT EXISTS chunks_tsv_idx ON chunks USING gin(tsv)`,
    `CREATE TABLE IF NOT EXISTS conversations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    )`,
    `CREATE INDEX IF NOT EXISTS conversations_user_idx ON conversations(user_id)`,
    `CREATE TABLE IF NOT EXISTS messages (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role text NOT NULL CHECK (role IN ('user','assistant')),
      content text NOT NULL,
      grounded boolean,
      citations jsonb NOT NULL DEFAULT '[]'::jsonb,
      related jsonb NOT NULL DEFAULT '[]'::jsonb,
      source_document_ids uuid[] NOT NULL DEFAULT '{}',
      created_at timestamptz NOT NULL DEFAULT now()
    )`,
    `CREATE INDEX IF NOT EXISTS messages_conversation_idx ON messages(conversation_id, created_at)`,
    `CREATE INDEX IF NOT EXISTS messages_sources_idx ON messages USING gin(source_document_ids)`,
  ];
}

export async function migrate(): Promise<void> {
  const client = await pool.connect();
  try {
    // Serialise concurrent migrators (e.g. several API replicas starting at once).
    await client.query("SELECT pg_advisory_lock(72817)");
    for (const sql of migrations(config.EMBEDDING_DIM)) await client.query(sql);
    await client.query("SELECT pg_advisory_unlock(72817)");
  } finally {
    client.release();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  migrate()
    .then(() => {
      console.log("migrations applied");
      return pool.end();
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
