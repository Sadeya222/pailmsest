# data-collector-api

Standalone Fastify ingest service that stores the consent decision and the last
90 days of site activity in Supabase for the AI training pipeline running on
the virtual server.

```
browser (consent popup + tracker)
   │  POST /api/v1/collect   x-api-key | Supabase JWT
   ▼
Fastify ── helmet · cors allow-list · rate limit · JSON schema · consent gate
   │  service role
   ▼
Supabase ── user_consents · user_activity_logs (RLS: service_role only)
   │
   ▼
training pipeline:  select * from training_window($1, 90);
```

## Endpoints

| Method | Path              | Auth                     | Notes                                            |
| ------ | ----------------- | ------------------------ | ------------------------------------------------ |
| `POST` | `/api/v1/collect` | `x-api-key` or user JWT  | 403 when `consent_accepted !== true`, nothing stored |
| `GET`  | `/health`         | none                     | uptime + live Supabase probe, `503` when degraded |

Success response:

```json
{ "status": "stored", "inserted_count": 118, "dropped_count": 2, "consent_recorded": true }
```

## Local setup

```bash
cd data-collector-api
cp .env.example .env          # fill SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY,
                              # COLLECTOR_API_KEY, CORS_ORIGINS
npm install
npm run dev                   # http://127.0.0.1:8787
```

Apply the schema first (Supabase SQL editor or the CLI):

```bash
supabase db push              # runs supabase/migrations/0001_init_consent_and_activity.sql
```

`CORS_ORIGINS` must contain the exact site origin (for example
`http://localhost:3000` while developing), otherwise the browser fetch is
rejected before it reaches the handler.

## Configuration

See [`.env.example`](.env.example) for every variable with comments. The ones
that matter most:

| Variable                    | Purpose                                                        |
| --------------------------- | -------------------------------------------------------------- |
| `SUPABASE_URL`              | Project URL                                                     |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-only key that bypasses RLS — never expose it             |
| `AUTH_MODE`                 | `api_key_or_jwt` · `api_key` · `supabase_jwt`                   |
| `COLLECTOR_API_KEY`         | Expected `x-api-key` value (constant-time comparison)          |
| `CORS_ORIGINS`              | Exact allowed origins, comma separated                          |
| `WINDOW_DAYS` / `RETENTION_DAYS` | 90-day ingest filter and scheduled prune                  |
| `BODY_LIMIT_BYTES`          | 512 KiB request cap (keep nginx `client_max_body_size` in sync) |

## Scripts

```bash
npm start        # node src/server.js (SIGINT/SIGTERM graceful shutdown)
npm run dev      # node --watch
npm run smoke    # in-process behaviour checks: auth, schema, consent gate, CORS
npm run verify   # live end-to-end check against the running API + real Supabase
```

`npm run verify` (→ `scripts/verify-live.mjs`) reads `.env`, hits `/health`,
writes a real probe row with real machine facts, reads it back out of Supabase
with the service role, asserts the 401/403/dropped-window paths, then deletes
only the rows it created (pass `--keep` to retain them).

## Deployment

| Method | File                              | Command                                        |
| ------ | --------------------------------- | ---------------------------------------------- |
| Docker | `Dockerfile`                      | `docker build -t data-collector-api . && docker run --env-file .env -p 8787:8787 data-collector-api` |
| PM2    | `ecosystem.config.cjs`            | `pm2 start ecosystem.config.cjs --env production && pm2 save` |
| systemd| `deploy/data-collector-api.service` | `systemctl enable --now data-collector-api`   |
| nginx  | `deploy/nginx.conf`               | TLS reverse proxy, edge rate limit, 512 KiB body cap |

Secrets belong in `/opt/data-collector-api/.env` (mode `0600`, owner
`datacollector`) — never in the process file, the image or the repo.

## Retention

* Ingest drops `occurred_at` older than `WINDOW_DAYS` or more than five
  minutes in the future (`dropped_count` in the response).
* A scheduled prune deletes rows older than `RETENTION_DAYS` every
  `PRUNE_INTERVAL_MS` and logs the number removed.
* `user_activity_logs (user_id, occurred_at DESC)` is the index your pipeline
  scans; `training_window(user_id, days)` is the shipped helper function.
