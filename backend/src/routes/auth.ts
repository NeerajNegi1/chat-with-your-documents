import bcrypt from "bcryptjs";
import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { checkPassword, clearSession, hashPassword, requireAuth, setSession, type AuthedRequest } from "../auth/auth.js";
import { config } from "../config.js";
import { pool } from "../db/pool.js";
import { deleteUserDir } from "../storage.js";

export const authRouter = Router();

// Compared against when the email doesn't exist, so response time doesn't reveal which emails have accounts.
let dummyHash: string | undefined;
const getDummyHash = () => (dummyHash ??= bcrypt.hashSync("not-a-real-password", 12));

const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: config.NODE_ENV === "test" ? 1000 : 20,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many attempts. Try again in a few minutes." },
});

const credentials = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email address").max(254),
  password: z.string().min(8, "Use at least 8 characters").max(200),
});

authRouter.post("/signup", limiter, async (req, res) => {
  const parsed = credentials.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]!.message });
  const { email, password } = parsed.data;
  const hash = await hashPassword(password);
  const { rows } = await pool.query(
    `INSERT INTO users (email, password_hash) VALUES ($1, $2) ON CONFLICT (email) DO NOTHING RETURNING id, email`,
    [email, hash],
  );
  if (!rows[0]) return res.status(409).json({ error: "An account with this email already exists. Sign in instead." });
  setSession(res, rows[0].id);
  res.status(201).json({ user: rows[0] });
});

authRouter.post("/login", limiter, async (req, res) => {
  const parsed = credentials.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Email or password is incorrect" });
  const { rows } = await pool.query(`SELECT id, email, password_hash FROM users WHERE email = $1`, [parsed.data.email]);
  const user = rows[0];
  // Same message (and a hash comparison either way) whether or not the email exists.
  const ok = await checkPassword(parsed.data.password, user?.password_hash ?? getDummyHash());
  if (!user || !ok) return res.status(401).json({ error: "Email or password is incorrect" });
  setSession(res, user.id);
  res.json({ user: { id: user.id, email: user.email } });
});

authRouter.post("/logout", (_req, res) => {
  clearSession(res);
  res.status(204).end();
});

authRouter.get("/me", requireAuth, async (req: AuthedRequest, res) => {
  const { rows } = await pool.query(`SELECT id, email FROM users WHERE id = $1`, [req.userId]);
  if (!rows[0]) {
    clearSession(res);
    return res.status(401).json({ error: "Not signed in" });
  }
  res.json({ user: rows[0] });
});

/** Deletes the account and everything in it: rows cascade, then the stored files go. */
authRouter.delete("/account", requireAuth, async (req: AuthedRequest, res) => {
  await pool.query(`DELETE FROM users WHERE id = $1`, [req.userId]);
  await deleteUserDir(req.userId!);
  clearSession(res);
  res.status(204).end();
});
