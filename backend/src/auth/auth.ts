import bcrypt from "bcryptjs";
import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { config } from "../config.js";

export const SESSION_COOKIE = "docchat_session";
const SESSION_DAYS = 7;

export interface AuthedRequest extends Request {
  userId?: string;
}

export function hashPassword(pw: string): Promise<string> {
  return bcrypt.hash(pw, 12);
}

export function checkPassword(pw: string, hash: string): Promise<boolean> {
  return bcrypt.compare(pw, hash);
}

export function setSession(res: Response, userId: string) {
  const token = jwt.sign({ sub: userId }, config.JWT_SECRET, { expiresIn: `${SESSION_DAYS}d`, algorithm: "HS256" });
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true, // not readable from page JavaScript
    sameSite: "lax",
    secure: config.NODE_ENV === "production",
    maxAge: SESSION_DAYS * 24 * 3600 * 1000,
    path: "/",
  });
}

export function clearSession(res: Response) {
  res.clearCookie(SESSION_COOKIE, { path: "/" });
}

/** Every route behind this middleware gets req.userId from a verified token, never from the client. */
export function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  const token = req.cookies?.[SESSION_COOKIE];
  if (!token) return res.status(401).json({ error: "Not signed in" });
  try {
    const payload = jwt.verify(token, config.JWT_SECRET, { algorithms: ["HS256"] }) as { sub?: string };
    if (!payload.sub) throw new Error("no subject");
    req.userId = payload.sub;
    next();
  } catch {
    clearSession(res);
    res.status(401).json({ error: "Session expired. Sign in again." });
  }
}
