import { Router } from "express";
import { z } from "zod";
import { requireAuth, type AuthedRequest } from "../auth/auth.js";
import { pool, withTransaction } from "../db/pool.js";
import { answerQuestion, type Turn } from "../rag/answer.js";

export const conversationsRouter = Router();
conversationsRouter.use(requireAuth);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const MESSAGE_COLS = `id, role, content, grounded, citations, related, created_at AS "createdAt"`;

conversationsRouter.get("/", async (req: AuthedRequest, res) => {
  const { rows } = await pool.query(
    `SELECT id, title, created_at AS "createdAt" FROM conversations WHERE user_id = $1 ORDER BY created_at DESC LIMIT 100`,
    [req.userId],
  );
  res.json({ conversations: rows });
});

conversationsRouter.post("/", async (req: AuthedRequest, res) => {
  const { rows } = await pool.query(
    `INSERT INTO conversations (user_id, title) VALUES ($1, 'New chat') RETURNING id, title, created_at AS "createdAt"`,
    [req.userId],
  );
  res.status(201).json({ conversation: rows[0] });
});

async function ownedConversation(id: string, userId: string) {
  if (!UUID.test(id)) return null;
  const { rows } = await pool.query(`SELECT id, title FROM conversations WHERE id = $1 AND user_id = $2`, [id, userId]);
  return rows[0] ?? null;
}

conversationsRouter.get("/:id", async (req: AuthedRequest, res) => {
  const convo = await ownedConversation(String(req.params.id), req.userId!);
  if (!convo) return res.status(404).json({ error: "Chat not found" });
  const { rows } = await pool.query(
    `SELECT ${MESSAGE_COLS} FROM messages WHERE conversation_id = $1 AND user_id = $2 ORDER BY created_at, role DESC`,
    [convo.id, req.userId],
  );
  res.json({ conversation: { ...convo, messages: rows } });
});

conversationsRouter.delete("/:id", async (req: AuthedRequest, res) => {
  const { rowCount } = await pool.query(`DELETE FROM conversations WHERE id = $1 AND user_id = $2`, [
    UUID.test(String(req.params.id)) ? req.params.id : null,
    req.userId,
  ]);
  if (!rowCount) return res.status(404).json({ error: "Chat not found" });
  res.status(204).end();
});

const ask = z.object({
  content: z.string().trim().min(1, "Type a question").max(2000, "Keep questions under 2,000 characters"),
  documentIds: z.array(z.string().regex(UUID)).max(50).optional(),
});

conversationsRouter.post("/:id/messages", async (req: AuthedRequest, res) => {
  const convo = await ownedConversation(String(req.params.id), req.userId!);
  if (!convo) return res.status(404).json({ error: "Chat not found" });
  const parsed = ask.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]!.message });

  const history = await pool.query(
    `SELECT role, content FROM messages WHERE conversation_id = $1 ORDER BY created_at DESC, role ASC LIMIT 6`,
    [convo.id],
  );
  const turns: Turn[] = history.rows.reverse();

  let answer;
  try {
    answer = await answerQuestion({
      userId: req.userId!,
      question: parsed.data.content,
      history: turns,
      documentIds: parsed.data.documentIds,
    });
  } catch (err) {
    console.error("answer failed:", err instanceof Error ? err.message : err);
    return res.status(502).json({ error: "The AI service didn't respond. Please try again in a moment." });
  }

  const messages = await withTransaction(async (client) => {
    const user = await client.query(
      `INSERT INTO messages (conversation_id, user_id, role, content) VALUES ($1, $2, 'user', $3) RETURNING ${MESSAGE_COLS}`,
      [convo.id, req.userId, parsed.data.content],
    );
    const assistant = await client.query(
      `INSERT INTO messages (conversation_id, user_id, role, content, grounded, citations, related, source_document_ids, created_at)
       VALUES ($1, $2, 'assistant', $3, $4, $5, $6, $7, now() + interval '1 millisecond') RETURNING ${MESSAGE_COLS}`,
      [convo.id, req.userId, answer.content, answer.grounded, JSON.stringify(answer.citations), JSON.stringify(answer.related), answer.sourceDocumentIds],
    );
    if (convo.title === "New chat") {
      const title = parsed.data.content.length > 60 ? parsed.data.content.slice(0, 57) + "…" : parsed.data.content;
      await client.query(`UPDATE conversations SET title = $2 WHERE id = $1`, [convo.id, title]);
    }
    return [user.rows[0], assistant.rows[0]];
  });
  res.status(201).json({ messages });
});
