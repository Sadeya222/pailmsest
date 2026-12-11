# Palimpsest

Palimpsest is a consent-first, first-party activity collector with a 90-day retention window. The Next.js site presents consent controls and the browser collector; a separate Fastify service accepts consented batches and writes to Supabase using a server-only service-role key.

## Architecture

- **Web app:** Next.js 16, deployed on Vercel from the repository root.
- **Database:** Supabase Postgres. The schema lives in `supabase/migrations/0001_init_consent_and_activity.sql`.
- **Ingest API:** `data-collector-api/`, a separate long-running Fastify service. It must be deployed to a Node/container host that supports a persistent HTTP server; it is not part of the Next.js deployment.
- **Privacy:** Browser collection stays disabled when `NEXT_PUBLIC_COLLECTOR_ENDPOINT` is empty. The ingest API rejects requests unless consent is explicitly granted. Never expose `SUPABASE_SERVICE_ROLE_KEY` to the browser or Next.js public environment.

## Local web app

```bash
npm ci
cp .env.example .env.local
# Set DATABASE_URL to the Supabase Postgres connection string (TLS required).
npm run dev
```

`DATABASE_URL` is needed for the app's live Postgres health probe. The site can still build without it; the health response will report `database_ok: false` until configured. For Supabase, use the connection string from **Project Settings → Database → Connection string** and require TLS (`sslmode=require`). Do not commit `.env.local`.

## Supabase schema

The migration has been applied to project `ysurvspcraqdofacvvrm` (region `ap-southeast-2`). For a new environment, apply the SQL file with the Supabase CLI or SQL editor. The two collector tables have RLS enabled, with grants restricted to `service_role`.

## Admin records room

Visit `/admin` to browse activity logs and consent receipts. The interface is password-gated and the API verifies a signed, HTTP-only, same-site session cookie before every records request. It includes user-ID filtering, newest-first pagination, and formatted JSON event payloads. The admin page is marked `noindex` and the API responses are not cached.

The records API runs as the Supabase Edge Function in `supabase/functions/admin-records/`. It uses Supabase's built-in server-side service-role credential, while the Next.js server calls it with a separate shared `ADMIN_API_TOKEN`. Configure that token as a Supabase Edge Function secret and as a Vercel Production environment variable.

Set these **server-only** variables in Vercel (Production and any Preview environment you want to allow):

- `ADMIN_PASSWORD` — private administrator password, at least 16 characters.
- `ADMIN_SESSION_SECRET` — random signing secret, at least 32 characters.
- `ADMIN_API_TOKEN` — a different random secret shared with the Supabase Edge Function.
- `SUPABASE_URL` — `https://ysurvspcraqdofacvvrm.supabase.co` for this project.

Set the same `ADMIN_API_TOKEN` in Supabase Edge Function secrets. The function is deployed with JWT verification disabled because it validates this high-entropy token itself; it has no browser CORS access. Never prefix secrets with `NEXT_PUBLIC_` or commit them. After setting them, redeploy. Admin sessions expire after eight hours. `DATABASE_URL` is separately needed if you want the web app's Postgres health probe to show connected.

## Collector API

See [`data-collector-api/README.md`](data-collector-api/README.md) for installation, configuration, endpoints, smoke tests, and deployment options. Configure at least:

- `SUPABASE_URL` — `https://ysurvspcraqdofacvvrm.supabase.co`
- `SUPABASE_SERVICE_ROLE_KEY` — server-side only; keep it in the API host's secret manager
- `COLLECTOR_API_KEY` — a newly generated value of at least 16 characters
- `CORS_ORIGINS` — the exact HTTPS origin of the deployed Vercel site

After deploying the API, set these Vercel project variables for the web app:

- `NEXT_PUBLIC_COLLECTOR_ENDPOINT` — the API's HTTPS origin, without a trailing slash
- `NEXT_PUBLIC_COLLECTOR_API_KEY` — the API key corresponding to `COLLECTOR_API_KEY` (this key is intentionally public in the browser bundle; use rate limiting, origin restrictions, and rotation)
- `DATABASE_URL` — Supabase Postgres connection string (server-side only)

The API endpoint is intentionally left unset until there is a real deployed API origin; this avoids sending browser requests to localhost or to a placeholder host.

## Checks

```bash
npm run typecheck
npm run lint
npm run build

cd data-collector-api
npm ci
SUPABASE_URL=https://example.supabase.co \
SUPABASE_SERVICE_ROLE_KEY=local-smoke-placeholder \
COLLECTOR_API_KEY=local-smoke-key-12345678 \
CORS_ORIGINS=https://example.com npm run smoke
```
