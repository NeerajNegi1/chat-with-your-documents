import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { config } from "./config.js";

/**
 * Original files live on local disk under UPLOAD_DIR/<userId>/<versionId><ext>, never under a
 * public path. Names are server-generated UUIDs, so a user-supplied filename never reaches the
 * filesystem. Swap for S3 (with SSE-KMS) in production; the interface stays the same.
 */
export async function saveFile(userId: string, versionId: string, ext: string, data: Buffer): Promise<string> {
  const dir = path.resolve(config.UPLOAD_DIR, userId);
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `${versionId}${ext}`);
  await writeFile(file, data, { mode: 0o600 });
  return file;
}

export async function deleteFile(storagePath: string | null | undefined): Promise<void> {
  if (!storagePath) return;
  const root = path.resolve(config.UPLOAD_DIR);
  const target = path.resolve(storagePath);
  if (!target.startsWith(root + path.sep)) throw new Error("Refusing to delete outside the upload directory");
  await rm(target, { force: true });
}

export async function deleteUserDir(userId: string): Promise<void> {
  await rm(path.resolve(config.UPLOAD_DIR, userId), { recursive: true, force: true });
}
