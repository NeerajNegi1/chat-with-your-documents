"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import { api, ApiError, pageLabel, type Citation, type Message } from "@/lib/api";

interface Props {
  conversationId: string | null;
  refresh: number;
  ensureConversation: () => Promise<string>;
  onAsked: () => void;
  scope: string[];
  hasReadyDocuments: boolean;
}

export function Chat({ conversationId, refresh, ensureConversation, onAsked, scope, hasReadyDocuments }: Props) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [source, setSource] = useState<Citation | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  // Set when this component creates the conversation itself, so we don't refetch (and wipe) it.
  const createdHere = useRef<string | null>(null);

  useEffect(() => {
    if (conversationId && createdHere.current === conversationId) {
      createdHere.current = null;
      return;
    }
    let cancelled = false;
    const load: Promise<Message[]> = conversationId
      ? api<{ conversation: { messages: Message[] } }>(`/conversations/${conversationId}`).then((r) => r.conversation.messages)
      : Promise.resolve([]);
    load
      .catch(() => [] as Message[])
      .then((m) => {
        if (cancelled) return;
        setMessages(m);
        setSource(null);
      });
    return () => {
      cancelled = true;
    };
  }, [conversationId, refresh]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, pending]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const question = draft.trim();
    if (!question || pending) return;
    setDraft("");
    setError(null);
    setPending(question);
    try {
      const existing = conversationId;
      const id = await ensureConversation();
      if (id !== existing) createdHere.current = id;
      const res = await api<{ messages: Message[] }>(`/conversations/${id}/messages`, {
        method: "POST",
        body: JSON.stringify({ content: question, documentIds: scope.length ? scope : undefined }),
      });
      setMessages((m) => [...m, ...res.messages]);
      onAsked();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't reach the server.");
      setDraft(question);
    } finally {
      setPending(null);
    }
  }

  return (
    <div className="flex min-h-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-6">
          <div className="mx-auto max-w-3xl space-y-6">
            {messages.length === 0 && !pending && <EmptyState hasReadyDocuments={hasReadyDocuments} />}
            {messages.map((m) =>
              m.role === "user" ? (
                <UserBubble key={m.id} text={m.content} />
              ) : (
                <AnswerCard key={m.id} message={m} onOpen={setSource} active={source} />
              ),
            )}
            {pending && (
              <>
                <UserBubble text={pending} />
                <div className="animate-pulse text-sm text-slate-500">Searching your documents and checking the answer…</div>
              </>
            )}
            <div ref={bottom} />
          </div>
        </div>
        <form onSubmit={submit} className="border-t border-slate-200 bg-white px-6 py-4">
          <div className="mx-auto max-w-3xl">
            {error && <p className="mb-2 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
            <div className="flex gap-2">
              <textarea
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    e.currentTarget.form?.requestSubmit();
                  }
                }}
                rows={1}
                maxLength={2000}
                placeholder={scope.length ? `Ask about the ${scope.length} selected document(s)…` : "Ask a question about your documents…"}
                className="max-h-40 min-h-[44px] flex-1 resize-y rounded-lg border border-slate-300 px-3 py-2.5 text-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-200"
              />
              <button
                type="submit"
                disabled={!draft.trim() || !!pending}
                className="rounded-lg bg-indigo-600 px-4 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                Ask
              </button>
            </div>
          </div>
        </form>
      </div>
      {source && <SourcePanel citation={source} onClose={() => setSource(null)} />}
    </div>
  );
}

function EmptyState({ hasReadyDocuments }: { hasReadyDocuments: boolean }) {
  return (
    <div className="mt-16 text-center text-slate-500">
      <p className="text-lg font-medium text-slate-700">{hasReadyDocuments ? "Ask anything about your documents" : "Upload a document to get started"}</p>
      <p className="mt-2 text-sm">
        Answers come only from your files and cite the exact passage. If the answer isn&apos;t in them, you&apos;ll be told so.
      </p>
    </div>
  );
}

function UserBubble({ text }: { text: string }) {
  return (
    <div className="flex justify-end">
      <div className="max-w-[80%] whitespace-pre-wrap rounded-2xl rounded-br-sm bg-indigo-600 px-4 py-2 text-sm text-white">{text}</div>
    </div>
  );
}

function AnswerCard({ message, onOpen, active }: { message: Message; onOpen: (c: Citation) => void; active: Citation | null }) {
  const byN = new Map(message.citations.map((c) => [c.n, c]));
  const notFound = message.grounded === false;
  const removed = message.grounded === null;
  return (
    <div
      className={`rounded-xl border px-4 py-3 text-sm leading-relaxed ${
        notFound ? "border-amber-200 bg-amber-50" : removed ? "border-slate-200 bg-slate-100 text-slate-500" : "border-slate-200 bg-white"
      }`}
    >
      {notFound && <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-amber-700">Not found in your documents</div>}
      <div className="whitespace-pre-wrap">
        {message.content.split(/(\[\d+\])/g).map((part, i) => {
          const m = /^\[(\d+)\]$/.exec(part);
          const c = m ? byN.get(Number(m[1])) : undefined;
          if (!c) return <Fragment key={i}>{part}</Fragment>;
          return (
            <button
              key={i}
              onClick={() => onOpen(c)}
              title={`${c.title}${pageLabel(c) ? `, ${pageLabel(c)}` : ""}`}
              className="mx-0.5 rounded bg-indigo-100 px-1 align-super text-[10px] font-semibold text-indigo-700 hover:bg-indigo-200"
            >
              {c.n}
            </button>
          );
        })}
      </div>
      {message.citations.length > 0 && (
        <div className="mt-3 space-y-1 border-t border-slate-100 pt-2">
          {message.citations.map((c) => (
            <SourceRow key={c.n} c={c} label={String(c.n)} onOpen={onOpen} active={active === c} />
          ))}
        </div>
      )}
      {message.related.length > 0 && (
        <details className="mt-3 border-t border-amber-200 pt-2">
          <summary className="cursor-pointer text-xs text-amber-800">Closest passages I found (not verified as an answer)</summary>
          <div className="mt-1 space-y-1">
            {message.related.map((c) => (
              <SourceRow key={c.n} c={c} label="·" onOpen={onOpen} active={active === c} />
            ))}
          </div>
        </details>
      )}
    </div>
  );
}

function SourceRow({ c, label, onOpen, active }: { c: Citation; label: string; onOpen: (c: Citation) => void; active: boolean }) {
  const page = pageLabel(c);
  return (
    <button
      onClick={() => onOpen(c)}
      className={`flex w-full items-start gap-2 rounded px-1 py-1 text-left text-xs hover:bg-slate-50 ${active ? "bg-indigo-50" : ""}`}
    >
      <span className="mt-0.5 shrink-0 font-semibold text-indigo-700">[{label}]</span>
      <span className="min-w-0">
        <span className="font-medium text-slate-700">{c.title}</span>
        <span className="text-slate-500">
          {page ? ` · ${page}` : ""} · v{c.version}
        </span>
        {c.quote && <span className="block truncate italic text-slate-500">“{c.quote}”</span>}
      </span>
    </button>
  );
}

/** Shows the full passage an answer came from, with the quoted words highlighted. */
function SourcePanel({ citation, onClose }: { citation: Citation; onClose: () => void }) {
  const page = pageLabel(citation);
  return (
    <aside className="flex w-96 shrink-0 flex-col border-l border-slate-200 bg-white">
      <div className="flex items-start justify-between border-b border-slate-200 px-4 py-3">
        <div className="min-w-0">
          <div className="truncate text-sm font-medium">{citation.title}</div>
          <div className="text-xs text-slate-500">
            {citation.filename}
            {page ? ` · ${page}` : ""} · version {citation.version}
          </div>
        </div>
        <button onClick={onClose} className="ml-2 rounded px-2 text-slate-500 hover:bg-slate-100" aria-label="Close source">
          ✕
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto whitespace-pre-wrap px-4 py-3 font-mono text-xs leading-relaxed text-slate-700">
        <Highlighted text={citation.excerpt} quote={citation.quote} />
      </div>
    </aside>
  );
}

function Highlighted({ text, quote }: { text: string; quote: string }) {
  const parts = quote
    .split(/\s*(?:\.\.\.|…)\s*/)
    .map((p) => p.replace(/^["'“”\s]+|["'“”\s.,;:]+$/g, ""))
    .filter((p) => p.length > 3);
  if (!parts.length) return <>{text}</>;
  // Allow any whitespace / table pipes between words, since quotes are checked the same way server-side.
  const pattern = parts
    .map((p) =>
      p
        .split(/\s+/)
        .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
        .join("[\\s|]+"),
    )
    .join("|");
  const re = new RegExp(`(${pattern})`, "gi");
  return (
    <>
      {text.split(re).map((seg, i) => (i % 2 === 1 ? <mark key={i}>{seg}</mark> : <Fragment key={i}>{seg}</Fragment>))}
    </>
  );
}
