// Types mirror the Express API responses.

export interface User {
  id: string;
  email: string;
}

export interface Version {
  id: string;
  version: number;
  filename: string;
  sizeBytes: number;
  status: "processing" | "ready" | "failed" | "superseded";
  error: string | null;
  pageCount: number | null;
  chunkCount: number | null;
  summary: string | null;
  warnings: string[];
  createdAt: string;
}

export interface DocumentItem {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  current: Version | null;
  latest: Version | null;
}

export interface Citation {
  n: number;
  documentId: string;
  versionId: string;
  version: number;
  title: string;
  filename: string;
  pageStart: number | null;
  pageEnd: number | null;
  quote: string;
  excerpt: string;
}

export interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  grounded: boolean | null;
  citations: Citation[];
  related: Citation[];
  createdAt: string;
}

export interface Conversation {
  id: string;
  title: string;
  createdAt: string;
}

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public body: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const isForm = init.body instanceof FormData;
  const res = await fetch(`/api${path}`, {
    ...init,
    credentials: "same-origin",
    headers: isForm || !init.body ? init.headers : { "content-type": "application/json", ...init.headers },
  });
  if (res.status === 204) return undefined as T;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(body.error ?? `Request failed (${res.status})`, res.status, body);
  return body as T;
}

export function pageLabel(c: Pick<Citation, "pageStart" | "pageEnd">): string | null {
  if (c.pageStart === null) return null;
  return c.pageStart === c.pageEnd ? `p. ${c.pageStart}` : `pp. ${c.pageStart}–${c.pageEnd}`;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
