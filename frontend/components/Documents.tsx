"use client";

import { useRef, useState } from "react";
import { api, ApiError, formatBytes, type DocumentItem, type Version } from "@/lib/api";

const ACCEPT = ".pdf,.docx,.txt,.md";

interface Props {
  documents: DocumentItem[];
  selected: Set<string>;
  onToggle: (id: string) => void;
  onChanged: () => void;
}

/** Upload, list, version and delete documents. */
export function Documents({ documents, selected, onToggle, onChanged }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [conflict, setConflict] = useState<{ file: File; documentId: string; message: string } | null>(null);
  const [replaceTarget, setReplaceTarget] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  async function send(file: File, fields: Record<string, string> = {}) {
    setNotice(null);
    const form = new FormData();
    form.append("file", file);
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    try {
      await api("/documents", { method: "POST", body: form });
      onChanged();
    } catch (err) {
      if (err instanceof ApiError && err.body.code === "SAME_NAME") {
        setConflict({ file, documentId: String(err.body.documentId), message: err.message });
      } else {
        setNotice(err instanceof ApiError ? err.message : `Couldn't upload ${file.name}.`);
      }
    }
  }

  async function handleFiles(files: FileList | null) {
    if (!files) return;
    const target = replaceTarget;
    setReplaceTarget(null);
    for (const file of Array.from(files)) {
      await send(file, target ? { replaceDocumentId: target } : {});
    }
    if (input.current) input.current.value = "";
  }

  async function remove(doc: DocumentItem) {
    const ok = window.confirm(
      `Delete "${doc.title}"?\n\nThis permanently removes the file, every version of it, and any answers that were based on it.`,
    );
    if (!ok) return;
    try {
      await api(`/documents/${doc.id}`, { method: "DELETE" });
      setOpenId(null);
      onChanged();
    } catch (err) {
      setNotice(err instanceof ApiError ? err.message : "Couldn't delete the document.");
    }
  }

  function pickNewVersion(docId: string) {
    setReplaceTarget(docId);
    input.current?.click();
  }

  return (
    <section className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between px-4 pt-4">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Documents</h2>
        {selected.size > 0 && <span className="text-xs text-indigo-600">Asking {selected.size} selected</span>}
      </div>

      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          handleFiles(e.dataTransfer.files);
        }}
        onClick={() => {
          setReplaceTarget(null);
          input.current?.click();
        }}
        className={`mx-4 mt-3 cursor-pointer rounded-lg border-2 border-dashed px-3 py-4 text-center text-sm transition ${
          dragging ? "border-indigo-400 bg-indigo-50" : "border-slate-300 hover:border-indigo-300 hover:bg-white"
        }`}
      >
        <span className="font-medium text-indigo-600">Upload files</span>
        <span className="text-slate-500"> or drop them here</span>
        <div className="mt-1 text-xs text-slate-400">PDF, Word, text or Markdown</div>
      </div>
      <input ref={input} type="file" accept={ACCEPT} multiple className="hidden" onChange={(e) => handleFiles(e.target.files)} />

      {notice && <p className="mx-4 mt-2 rounded-md bg-red-50 px-3 py-2 text-xs text-red-700">{notice}</p>}
      {conflict && (
        <div className="mx-4 mt-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
          <p>{conflict.message}</p>
          <div className="mt-2 flex gap-2">
            <button
              className="rounded bg-amber-600 px-2 py-1 font-medium text-white hover:bg-amber-700"
              onClick={() => {
                const c = conflict;
                setConflict(null);
                send(c.file, { replaceDocumentId: c.documentId });
              }}
            >
              Replace with new version
            </button>
            <button
              className="rounded border border-amber-300 px-2 py-1 hover:bg-amber-100"
              onClick={() => {
                const c = conflict;
                setConflict(null);
                send(c.file, { keepBoth: "true" });
              }}
            >
              Keep both
            </button>
            <button className="px-2 py-1 text-amber-800 hover:underline" onClick={() => setConflict(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      <ul className="mt-3 min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-4">
        {documents.length === 0 && <li className="px-2 text-sm text-slate-500">No documents yet.</li>}
        {documents.map((doc) => (
          <li key={doc.id} className="rounded-md hover:bg-white">
            <div className="flex items-start gap-2 px-2 py-2">
              <input
                type="checkbox"
                aria-label={`Ask only selected documents: ${doc.title}`}
                title="Limit questions to selected documents"
                checked={selected.has(doc.id)}
                disabled={!doc.current}
                onChange={() => onToggle(doc.id)}
                className="mt-1 accent-indigo-600"
              />
              <button className="min-w-0 flex-1 text-left" onClick={() => setOpenId(openId === doc.id ? null : doc.id)}>
                <div className="truncate text-sm font-medium">{doc.title}</div>
                <StatusLine doc={doc} />
              </button>
            </div>
            {openId === doc.id && <DocumentDetail doc={doc} onNewVersion={() => pickNewVersion(doc.id)} onDelete={() => remove(doc)} />}
          </li>
        ))}
      </ul>
    </section>
  );
}

function StatusLine({ doc }: { doc: DocumentItem }) {
  const { current, latest } = doc;
  const warn = current?.warnings.length ? " · ⚠ check" : "";
  if (latest && latest.status === "processing") {
    return (
      <div className="text-xs text-indigo-600">
        {current ? `v${current.version} live · processing v${latest.version}…` : "Processing…"}
      </div>
    );
  }
  if (latest && latest.status === "failed") {
    return <div className="text-xs text-red-600">{current ? `v${current.version} live · v${latest.version} failed` : "Failed to process"}</div>;
  }
  if (!current) return <div className="text-xs text-slate-500">Not available</div>;
  return (
    <div className="text-xs text-slate-500">
      v{current.version}
      {current.pageCount ? ` · ${current.pageCount} pages` : ""} · {formatBytes(current.sizeBytes)}
      <span className="text-amber-600">{warn}</span>
    </div>
  );
}

function DocumentDetail({ doc, onNewVersion, onDelete }: { doc: DocumentItem; onNewVersion: () => void; onDelete: () => void }) {
  const failed: Version | null = doc.latest?.status === "failed" ? doc.latest : null;
  return (
    <div className="mx-2 mb-2 space-y-2 rounded-md border border-slate-200 bg-white p-3 text-xs text-slate-700">
      {failed && <p className="rounded bg-red-50 p-2 text-red-700">v{failed.version}: {failed.error}</p>}
      {doc.current?.warnings.map((w) => (
        <p key={w} className="rounded bg-amber-50 p-2 text-amber-900">
          ⚠ {w}
        </p>
      ))}
      {doc.current?.summary && (
        <div>
          <div className="font-semibold text-slate-500">What&apos;s inside</div>
          <p className="mt-1 leading-relaxed">{doc.current.summary}</p>
        </div>
      )}
      {doc.current && (
        <p className="text-slate-500">
          Live version: v{doc.current.version} ({doc.current.filename}), uploaded {new Date(doc.current.createdAt).toLocaleString()}. Only
          this version is used for answers.
        </p>
      )}
      <div className="flex gap-2 pt-1">
        <button onClick={onNewVersion} className="rounded border border-slate-300 px-2 py-1 hover:bg-slate-50">
          Upload new version
        </button>
        <button onClick={onDelete} className="rounded border border-red-200 px-2 py-1 text-red-700 hover:bg-red-50">
          Delete
        </button>
      </div>
    </div>
  );
}
