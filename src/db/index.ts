import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

const databaseUrl = process.env.DATABASE_URL?.trim() || null;

const globalForDb = globalThis as typeof globalThis & {
  __arenaNextJsPostgresqlPool?: Pool;
};

function createPool(): Pool {
  // Supabase Postgres requires TLS. `pg` picks up `sslmode=require` from the
  // connection string, but the pooler also accepts a bare URL, so enable SSL
  // explicitly for Supabase hosts when the URL doesn't already say otherwise.
  const isSupabaseHost = databaseUrl ? /\.supabase\.co/.test(databaseUrl) : false;
  const hasSslMode = databaseUrl ? /sslmode=/.test(databaseUrl) : false;

  return new Pool({
    connectionString: databaseUrl ?? undefined,
    ...(isSupabaseHost && !hasSslMode ? { ssl: { rejectUnauthorized: false } } : {}),
  });
}

export const pool: Pool | null = databaseUrl
  ? (globalForDb.__arenaNextJsPostgresqlPool ?? createPool())
  : null;

if (process.env.NODE_ENV !== "production" && pool) {
  globalForDb.__arenaNextJsPostgresqlPool = pool;
}

function missingDbError(): Error {
  return new Error(
    "DATABASE_URL is not set. Copy it from Supabase → Settings → Database → Connection string " +
      "(append ?sslmode=require) and set it in your environment (see .env.example).",
  );
}

// `db` is only used inside try/catch (homepage + /api/health), so when
// DATABASE_URL is missing we export a proxy that throws on use instead of
// throwing at import time. That keeps `next build` green on Vercel even
// before the variable is configured, and the site renders with the
// "database unavailable" state rather than crashing.
export const db = pool
  ? drizzle(pool)
  : (new Proxy(
      {},
      {
        get() {
          throw missingDbError();
        },
      },
    ) as ReturnType<typeof drizzle>);
