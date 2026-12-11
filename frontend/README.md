# Frontend

Next.js (App Router) + Tailwind CSS. All pages are client components that call the Express API
through `/api/*`, which `next.config.ts` rewrites to `BACKEND_URL` (default `http://localhost:4000`).

```bash
npm install
npm run dev     # http://localhost:3000, expects the API on :4000
```

See the root README for the full picture.
