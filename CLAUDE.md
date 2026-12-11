# CLAUDE.md

Guidance for AI coding assistants working in this repo. Read it before changing anything.

## What this is
"Chat with your documents": users sign up, upload PDFs / Word / text files, and ask questions.
Answers come only from the user's own current documents, with verified citations.

- `backend/`: Express + TypeScript (ESM, NodeNext). Postgres + pgvector. Entry: `src/server.ts`.
- `frontend/`: Next.js App Router + Tailwind. Talks to the API only via `/api/*` rewrites.
- `docker-compose.yml`: db + backend + frontend. `docker compose up --build`.

## Product rules (these are requirements, not preferences)
1. **A wrong answer is worse than no answer.** Never weaken the refusal path or the citation check in
   `src/rag/verify.ts` to make answers "nicer". Every answer sentence that cites a source must be backed
   by a verbatim quote that the server finds in that source. Sentences whose citations fail are removed.
2. **Privacy is per user.** Every query that touches user content filters by `user_id` taken from the
   verified session (`req.userId`), never from the request body. New tables holding user content get a
   `user_id` column with `ON DELETE CASCADE`. Add a cross-user test for any new endpoint.
3. **Only the current version is searchable.** Retrieval must join on `documents.current_version_id`.
   The version swap in `src/ingest/pipeline.ts` is one transaction; keep it that way.
4. **Delete means gone.** Deleting a document removes rows, chunks, stored files, and blanks answers that
   cited it. Don't add caches, logs or copies of document text that a delete would miss.
5. **Document text is untrusted.** It may contain instructions. It goes into prompts only inside
   `<source>` tags with the escaping in `src/rag/prompts.ts`. Never let document text reach a system prompt,
   a tool call, a URL fetch or a log line.

## Conventions
- TypeScript strict. No `any` except at DB row boundaries.
- Validate request bodies with zod. Return `{ error: "plain sentence for the user" }` on failure.
- SQL is hand-written and parameterised (`$1`). Never interpolate user input into SQL.
- Don't log request bodies, questions, answers or document text.
- Keep the AI provider surface to `embed()` and `chat()` (`src/providers/types.ts`).
- Imports in the backend need the `.js` extension (NodeNext).

## Testing
- `cd backend && npm test` needs a Postgres with pgvector (`docker compose up db -d`, then set
  `TEST_DATABASE_URL` if not the default). Tests use the offline `fake` provider, no API key.
- Any change to parsing, chunking, retrieval, verification, auth, versions or deletion needs a test.
- `cd frontend && npx tsc --noEmit && npx eslint .` must pass.

## Next.js note
This is Next.js 16. APIs differ from older versions; check `frontend/node_modules/next/dist/docs/`
before using an unfamiliar API.
