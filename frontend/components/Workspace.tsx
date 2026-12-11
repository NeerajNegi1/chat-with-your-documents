"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { api, ApiError, type Conversation, type DocumentItem, type User } from "@/lib/api";
import { Chat } from "./Chat";
import { Documents } from "./Documents";

export function Workspace() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [refresh, setRefresh] = useState(0);

  const loadDocuments = useCallback(async () => {
    const r = await api<{ documents: DocumentItem[] }>("/documents");
    setDocuments(r.documents);
    // Drop selections for documents that were deleted.
    setSelected((s) => new Set([...s].filter((id) => r.documents.some((d) => d.id === id && d.current))));
  }, []);

  const loadConversations = useCallback(async () => {
    const r = await api<{ conversations: Conversation[] }>("/conversations");
    setConversations(r.conversations);
  }, []);

  useEffect(() => {
    api<{ user: User }>("/auth/me")
      .then((r) => {
        setUser(r.user);
        loadDocuments();
        loadConversations();
      })
      .catch((err) => {
        if (err instanceof ApiError && err.status === 401) router.replace("/login");
      });
  }, [router, loadDocuments, loadConversations]);

  // Poll while anything is still processing.
  const processing = documents.some((d) => d.latest?.status === "processing");
  useEffect(() => {
    if (!processing) return;
    const t = setInterval(() => loadDocuments().catch(() => {}), 2000);
    return () => clearInterval(t);
  }, [processing, loadDocuments]);

  async function ensureConversation(): Promise<string> {
    if (activeId) return activeId;
    const r = await api<{ conversation: Conversation }>("/conversations", { method: "POST" });
    setActiveId(r.conversation.id);
    return r.conversation.id;
  }

  async function deleteConversation(id: string) {
    await api(`/conversations/${id}`, { method: "DELETE" });
    if (activeId === id) setActiveId(null);
    loadConversations();
  }

  async function logout() {
    await api("/auth/logout", { method: "POST" });
    router.replace("/login");
  }

  if (!user) return <div className="p-8 text-sm text-slate-500">Loading…</div>;

  return (
    <div className="flex h-full">
      <aside className="flex w-80 shrink-0 flex-col border-r border-slate-200 bg-slate-100/60">
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
          <span className="font-semibold tracking-tight">DocChat</span>
          <div className="flex items-center gap-2 text-xs text-slate-500">
            <span className="max-w-[9rem] truncate" title={user.email}>
              {user.email}
            </span>
            <button onClick={logout} className="rounded px-1.5 py-0.5 hover:bg-slate-200">
              Sign out
            </button>
          </div>
        </div>
        <Documents
          documents={documents}
          selected={selected}
          onToggle={(id) =>
            setSelected((s) => {
              const n = new Set(s);
              if (n.has(id)) n.delete(id);
              else n.add(id);
              return n;
            })
          }
          onChanged={() => {
            loadDocuments();
            loadConversations();
            // Answers based on a deleted document are blanked server-side; reload the open chat.
            setRefresh((r) => r + 1);
          }}
        />
        <section className="max-h-[40%] border-t border-slate-200">
          <div className="flex items-center justify-between px-4 pt-3">
            <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Chats</h2>
            <button onClick={() => setActiveId(null)} className="text-xs font-medium text-indigo-600 hover:underline">
              New chat
            </button>
          </div>
          <ul className="mt-2 max-h-56 space-y-0.5 overflow-y-auto px-2 pb-3">
            {conversations.map((c) => (
              <li key={c.id} className={`group flex items-center rounded-md ${c.id === activeId ? "bg-white shadow-sm" : "hover:bg-white"}`}>
                <button onClick={() => setActiveId(c.id)} className="min-w-0 flex-1 truncate px-2 py-1.5 text-left text-sm">
                  {c.title}
                </button>
                <button
                  onClick={() => deleteConversation(c.id)}
                  className="px-2 text-xs text-slate-400 opacity-0 hover:text-red-600 group-hover:opacity-100"
                  aria-label={`Delete chat ${c.title}`}
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>
        </section>
      </aside>
      <main className="flex min-w-0 flex-1 flex-col">
        <Chat
          conversationId={activeId}
          refresh={refresh}
          ensureConversation={ensureConversation}
          onAsked={loadConversations}
          scope={[...selected]}
          hasReadyDocuments={documents.some((d) => d.current)}
        />
      </main>
    </div>
  );
}
