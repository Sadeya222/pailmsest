import { db } from "@/db";
import { sql } from "drizzle-orm";

export const dynamic = "force-dynamic";

export async function GET() {
  let databaseOk = false;
  try {
    await db.execute(sql`select 1`);
    databaseOk = true;
  } catch {
    databaseOk = false;
  }

  // Always 200: the app itself is up even when the database isn't reachable.
  // `database_ok` tells operators whether Supabase Postgres is connected.
  return Response.json({
    ok: true,
    database_ok: databaseOk,
    checked_at: new Date().toISOString(),
  });
}
