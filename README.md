# Chat With Your Documents

Sign up, upload PDFs, Word files or text files, and ask questions. Answers come only from your own
current documents, and every claim points at the exact passage it came from. When the documents
don't answer the question, the app says so instead of guessing.

TypeScript throughout: Next.js + Tailwind frontend, Express backend, Postgres with pgvector.
The retrieval pipeline (parsing, chunking, search, citation checks) is written from scratch; no
RAG framework or chat-with-docs template.

## Run it

**One command** (needs Docker):

```bash
cp .env.example .env        # then set JWT_SECRET and OPENAI_API_KEY
docker compose up --build
```

Open http://localhost:3000, create an account, and drop in a file. Three sample PDFs are in
`samples/`: two versions of an employee handbook (leave days, allowances and notice period change
between them) and a vendor agreement with a planted prompt injection on page 2.

To look around without an API key, set `AI_PROVIDER=fake` and `EMBEDDING_DIM=256` in `.env`. The
fake provider is deterministic and offline: search and citations work, but answers are just the
best-matching sentence, so it is for trying the UI and running tests, not for judging quality.

**Local development** (Node 22, Postgres 16 with pgvector):

```bash
docker compose up db -d                    # or any Postgres with the vector extension
cd backend && npm install && npm run dev   # API on :4000, reads ../.env, migrates on start
cd frontend && npm install && npm run dev  # UI on :3000, proxies /api to :4000
```

**Tests** (backend, needs Postgres; uses the fake provider, no key):

```bash
cd backend && npm test          # 25 tests: unit + API integration
cd frontend && npx tsc --noEmit && npx eslint .
```

The integration tests expect a database at `postgresql://docchat:docchat@localhost:5432/docchat_test`
(override with `TEST_DATABASE_URL`).

## How it works

```
upload ──► store file ──► queue ──► parse ──► chunk ──► embed ──► swap in as current version
                                    (pages,    (tables     (title
                                     tables)    by row)     prefixed)

question ──► condense with chat history ──► hybrid search (vectors + keywords, this user only,
             current versions only) ──► similarity gate ──► model answers as JSON with quotes
             ──► server checks every quote against the source ──► answer with citations, or a refusal
```

**Ingestion** (`backend/src/ingest/`). Uploads are checked by extension and magic bytes, stored
under a per-user folder, and processed by a small in-process queue that also resumes unfinished
work after a restart. PDFs are parsed with pdf.js using text positions, not raw text order: lines are
rebuilt from coordinates, wide gaps become table cells, and tables come out as `| a | b |` rows.
Running headers, footers and page numbers that repeat across pages are stripped. Word files keep
their tables (via mammoth). Chunks are about 1,200 characters with overlap, prefer to break at
page boundaries, and tables are split by rows with the header row repeated in every piece, so a
row about "Earned leave" still says which column is "Days per year".

**Retrieval** (`backend/src/rag/retrieve.ts`). Two searches run in Postgres and are merged with
reciprocal rank fusion: cosine similarity over pgvector embeddings, and full-text search, which
catches exact terms like clause numbers and names that embeddings blur. Both join on
`documents.current_version_id` and the session's `user_id`, so old versions and other people's
files cannot come back.

**Answering** (`backend/src/rag/answer.ts`, `verify.ts`, `prompts.ts`). If nothing relevant was
found, the app refuses without calling the model. Otherwise the model must reply with JSON: the
answer with `[n]` markers, plus a short verbatim quote for each source it cites. The server then
checks each quote against that source's text (normalised for whitespace and punctuation). A
sentence whose citations fail is removed and the user is told part of the answer was cut. If no
citation survives, the answer becomes a refusal. The UI shows the cited passage with the quote
highlighted, plus the file, version and page.

## How each user need is met

| What users said | What the app does |
|---|---|
| Show where the answer came from; a wrong answer is worse than none | Quotes checked server-side; unverified sentences removed; refusal when nothing is found or nothing verifies; source panel highlights the quote |
| My documents are private | Every query filters by the user id from a signed httpOnly session cookie, never from the request; files stored per user; cross-user tests on the API |
| A newer version should replace the old one in answers | Uploading the same filename asks Replace or Keep both; the new version becomes current in one transaction only once it is fully processed, and old chunks and files are removed; a failed new version leaves the old one live |
| Long PDFs with tables | Position-based PDF parsing that rebuilds tables, header-repeating table chunks, page numbers on every citation |
| Documents written by other people | Document text goes into prompts only inside escaped `<source>` tags marked as untrusted; the model is told not to follow it; citations are verified anyway; files with instruction-like text get a visible warning naming the page |
| Delete means gone | Deleting removes the document, all versions, chunks and stored files, and replaces past answers that cited it with a note. Deleting the account removes everything |

## Decisions and trade-offs

- **Verify before showing, so no streaming.** Streaming would feel faster, but it would show
  text before the citations are checked. Given "a wrong answer is worse than no answer", I chose
  to wait a second or two and only show checked text.
- **Refuse first.** The similarity gate and the "no verified citation means refusal" rule will
  sometimes refuse a question the documents could answer. That is the intended direction of error.
  `MIN_SIMILARITY` is tunable.
- **Exact vector search per user, no ANN index.** Each user has a modest number of chunks, so an
  exact scan filtered by user is fast and always correct. An HNSW index with a user filter can
  silently return fewer results. At much larger scale I'd add per-user partitioning or an index
  with iterative scanning.
- **Hybrid search.** Embeddings alone miss exact identifiers ("clause 7.2", invoice numbers);
  keywords alone miss paraphrases. Rank fusion is simple and needs no tuning of score scales.
- **Hard delete, including derived answers.** Keeping old answers would keep quotes of a deleted
  document, which breaks "delete means gone". The cost is that conversations get gaps.
- **In-process queue.** Fine for one instance and simple to run. It restarts unfinished jobs on
  boot. Multiple instances would need a real queue (SQS or a Postgres job table with
  `SKIP LOCKED`).
- **Provider behind two functions.** The backend only needs `embed()` and `chat()`. OpenAI is the
  default; Amazon Bedrock (Titan embeddings + Claude) is built in. The embedding size is fixed when
  the database is created, so switching providers means re-embedding (today: a fresh database).
- **Postgres for everything.** Vectors, full-text search, users and documents in one database
  means one transaction for the version swap and one place to delete from.

## Not built, and why

- **OCR for scanned PDFs.** Scanned files are detected and fail with a clear message. OCR adds a
  heavy dependency and its own accuracy problems; it was the first thing to cut for time.
- **Streaming answers.** See above; it conflicts with checking citations first.
- **Sharing documents between users or teams.** Not asked for, and it complicates the privacy model.
- **Postgres row-level security.** Isolation is enforced in application queries and covered by
  tests. RLS would be a second line of defence.
- **Re-embedding on provider change, object storage (S3), virus scanning, email verification and
  password reset.** All needed for production, none needed to show the core.
- **Parsing images, charts and complex multi-level tables.** Text tables work; merged cells and
  charts do not.

## Biggest risks

1. **Data sent to the model provider.** Document passages go to OpenAI or Bedrock. For real
   customer documents this needs a provider agreement with no training and limited retention, or
   a self-hosted model.
2. **PDF layout.** Position-based table detection works on ordinary generated PDFs but will misread
   some layouts (merged cells, rotated text, multi-column pages). A wrongly joined table row can lead
   to an answer that is quoted correctly but read wrongly. Quote checking cannot catch that.
3. **Prompt injection is reduced, not solved.** Tagging, instructions and citation checks make a
   malicious document much less effective, and the worst case is a wrong but quoted answer, but no
   current method makes it impossible.
4. **Refusing too often.** The thresholds favour refusing. If users find it unhelpful, tuning needs
   a set of real questions with known answers, which I didn't have.
5. **Not yet tested against a live model at scale.** The pipeline is tested end to end with a
   deterministic fake provider. Real-model behaviour (how often quotes fail to verify, latency, cost)
   needs measuring with real documents.

## AI setup

I built this with an AI coding assistant. The setup that steered it:

- [`CLAUDE.md`](CLAUDE.md): the product rules written as hard requirements (wrong answer worse than
  none, per-user filtering, current version only, delete means gone, document text is untrusted),
  plus conventions and what must have tests.
- The prompts live in one file, [`backend/src/rag/prompts.ts`](backend/src/rag/prompts.ts), with the
  reasoning in comments.
- Tests as the check on the assistant: any change to parsing, retrieval, verification, auth,
  versions or deletion needs a test, and PDFs for tests are generated with real text positions
  (`backend/test/helpers/makePdf.ts`) rather than mocked.

**Where the AI was wrong, and how it was caught:**

- **Tables were not detected in real PDFs.** The first parser assumed a gap between text items
  means a new table cell. Unit tests with hand-made text items passed. A test that generated a real
  PDF and parsed it failed: pdf.js inserts whitespace-only items that bridge the gaps between
  columns, so every row came out as one cell. The fix drops whitespace-only items before measuring
  gaps.
- **The citation check let an unsupported sentence through.** The first version of the verifier
  removed a failed citation marker but kept the sentence, so a claim with a made-up quote still
  appeared, just without a number. A unit test that fed in a fabricated quote caught it. Now a
  sentence whose citations all fail is removed, and the user is told the answer was cut.

## Next steps

1. Measure against a live model with a small set of real questions and known answers; tune
   `MIN_SIMILARITY` and top-k from that.
2. OCR for scanned PDFs, and better handling of multi-column layouts.
3. Move ingestion to a real queue and files to object storage, then run several API instances.
4. Postgres row-level security as a second guard on user isolation.
5. Re-embedding job so the provider or embedding model can change without a fresh database.

## Project layout

```
backend/   Express API: auth, documents, conversations, ingestion, retrieval, answering
  src/ingest/   parsing (pdf.js layout, mammoth), chunking, injection scan, pipeline, queue
  src/rag/      prompts, hybrid retrieval, answer flow, citation verification
  src/providers OpenAI, Bedrock, fake
  test/         unit + API integration tests
frontend/  Next.js app: sign in, documents panel, chat with sources
samples/   sample PDFs (made by scripts/make_samples.py)
```
