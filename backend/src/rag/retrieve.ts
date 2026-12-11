import { pool, toVectorLiteral } from "../db/pool.js";

export interface RetrievedChunk {
  id: string;
  documentId: string;
  versionId: string;
  version: number;
  title: string;
  filename: string;
  hasPages: boolean;
  pageStart: number;
  pageEnd: number;
  content: string;
  similarity: number | null;
  keywordHit: boolean;
  score: number;
}

const CANDIDATES = 30;
const RRF_K = 60;

/**
 * Hybrid retrieval over ONE user's live documents:
 * - semantic: exact cosine distance with pgvector;
 * - keyword: Postgres full-text search, which catches what embeddings miss (invoice numbers,
 *   clause numbers, names, figures in tables);
 * - merged with reciprocal rank fusion.
 *
 * Both queries join on documents.current_version_id, so chunks from an old version can never
 * be returned, and both filter on user_id, so another user's chunks can never be returned.
 */
export async function retrieve(opts: {
  userId: string;
  queryEmbedding: number[];
  queryText: string;
  documentIds?: string[];
  topK: number;
}): Promise<{ chunks: RetrievedChunk[]; bestSimilarity: number; keywordHits: number }> {
  const scope = opts.documentIds?.length ? `AND d.id = ANY($3::uuid[])` : "";
  const base = `FROM chunks c
      JOIN documents d ON d.current_version_id = c.version_id AND d.user_id = $1
      JOIN document_versions v ON v.id = c.version_id AND v.status = 'ready'
     WHERE c.user_id = $1 ${scope}`;
  const cols = `c.id, c.document_id, c.version_id, v.version, d.title, v.filename, v.page_count, c.page_start, c.page_end, c.content`;

  const vec = await pool.query(
    `SELECT ${cols}, 1 - (c.embedding <=> $2::vector) AS similarity ${base}
      ORDER BY c.embedding <=> $2::vector LIMIT ${CANDIDATES}`,
    [opts.userId, toVectorLiteral(opts.queryEmbedding), ...(scope ? [opts.documentIds] : [])],
  );

  const terms = keywordQuery(opts.queryText);
  const kw = terms
    ? await pool.query(
        `SELECT ${cols}, ts_rank_cd(c.tsv, to_tsquery('english', $2)) AS rank ${base}
            AND c.tsv @@ to_tsquery('english', $2)
          ORDER BY rank DESC LIMIT ${CANDIDATES}`,
        [opts.userId, terms, ...(scope ? [opts.documentIds] : [])],
      )
    : { rows: [] as Record<string, unknown>[] };

  const merged = new Map<string, RetrievedChunk>();
  const add = (row: Record<string, any>, rank: number, kind: "vec" | "kw") => {
    const existing = merged.get(row.id);
    const chunk: RetrievedChunk = existing ?? {
      id: row.id,
      documentId: row.document_id,
      versionId: row.version_id,
      version: row.version,
      title: row.title,
      filename: row.filename,
      hasPages: row.page_count !== null,
      pageStart: row.page_start,
      pageEnd: row.page_end,
      content: row.content,
      similarity: null,
      keywordHit: false,
      score: 0,
    };
    chunk.score += 1 / (RRF_K + rank);
    if (kind === "vec") chunk.similarity = Number(row.similarity);
    else chunk.keywordHit = true;
    merged.set(row.id, chunk);
  };
  vec.rows.forEach((r, i) => add(r, i + 1, "vec"));
  kw.rows.forEach((r, i) => add(r, i + 1, "kw"));

  const chunks = [...merged.values()].sort((a, b) => b.score - a.score).slice(0, opts.topK);
  return {
    chunks,
    bestSimilarity: vec.rows.length ? Number(vec.rows[0]!.similarity) : 0,
    keywordHits: kw.rows.length,
  };
}

/** "What's the notice period in the 2024 contract?" -> "notice | period | 2024 | contract" (OR). */
export function keywordQuery(text: string): string | null {
  const words = [...new Set((text.toLowerCase().match(/[a-z0-9]{2,}/g) ?? []).filter((w) => !STOP.has(w)))];
  return words.length ? words.slice(0, 24).join(" | ") : null;
}

const STOP = new Set(
  "what which who whom whose when where why how is are was were be been the a an of to in on for and or with does do did my our your their this that these those there can could should would will shall from by at as it its about tell me please give show list".split(
    " ",
  ),
);
