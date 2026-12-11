// Private server-to-server records reader for the Palimpsest admin console.
// This endpoint is deliberately not CORS-enabled and must be called with
// ADMIN_API_TOKEN by the Next.js server, never by browser code.
declare const Deno: {
  env: { get(name: string): string | undefined };
  serve(handler: (request: Request) => Response | Promise<Response>): void;
};
const PAGE_SIZE = 25;
const TABLES = {
  consents: { name: "user_consents", order: "created_at.desc" },
  activity: { name: "user_activity_logs", order: "occurred_at.desc" },
} as const;

type Dataset = keyof typeof TABLES;

function constantTimeEqual(left: string, right: string) {
  const encoder = new TextEncoder();
  const a = encoder.encode(left);
  const b = encoder.encode(right);
  let difference = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i += 1) difference |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return difference === 0;
}

Deno.serve(async (request) => {
  if (request.method !== "POST") {
    return Response.json({ error: "Method not allowed." }, { status: 405, headers: { Allow: "POST", "Cache-Control": "no-store" } });
  }

  const expectedToken = Deno.env.get("ADMIN_API_TOKEN");
  const providedToken = request.headers.get("x-admin-token") ?? "";
  if (!expectedToken || !constantTimeEqual(providedToken, expectedToken)) {
    return Response.json({ error: "Unauthorized." }, { status: 401, headers: { "Cache-Control": "no-store" } });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) {
    return Response.json({ error: "Supabase service configuration is missing." }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }

  let rawInput: unknown;
  try {
    rawInput = await request.json();
  } catch {
    return Response.json({ error: "Invalid request." }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
  if (!rawInput || typeof rawInput !== "object") {
    return Response.json({ error: "Invalid request." }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
  const input = rawInput as { dataset?: unknown; page?: unknown; user?: unknown };

  const dataset = input.dataset as Dataset;
  if (!(dataset in TABLES)) {
    return Response.json({ error: "Choose a valid dataset." }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }

  const requestedPage = Number(input.page ?? 0);
  const page = Number.isSafeInteger(requestedPage) ? Math.max(0, requestedPage) : 0;
  const offset = page * PAGE_SIZE;
  if (!Number.isSafeInteger(offset) || offset > 2_000_000_000) {
    return Response.json({ error: "Page number is out of range." }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }

  const search = typeof input.user === "string"
    ? input.user.trim().slice(0, 128).replace(/[^a-zA-Z0-9_-]/g, "")
    : "";
  const table = TABLES[dataset];
  const query = new URLSearchParams({
    select: "*",
    order: table.order,
    limit: String(PAGE_SIZE),
    offset: String(offset),
  });
  if (search) query.set("user_id", `ilike.*${search.replace(/[,*()]/g, "") }*`);

  const url = `${supabaseUrl.replace(/\/$/, "")}/rest/v1/${table.name}?${query.toString()}`;
  try {
    const response = await fetch(url, {
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        Prefer: "count=exact",
        Range: `${offset}-${offset + PAGE_SIZE - 1}`,
        "Range-Unit": "items",
      },
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) {
      console.error("Admin records query failed with Supabase status", response.status);
      return Response.json({ error: "Supabase could not return the selected records." }, {
        status: response.status === 401 || response.status === 403 ? 503 : response.status,
        headers: { "Cache-Control": "no-store" },
      });
    }

    const rows = await response.json();
    const contentRange = response.headers.get("content-range") ?? "*/0";
    const totalRows = Number(contentRange.split("/")[1] ?? 0) || 0;
    return Response.json({ dataset, page, pageSize: PAGE_SIZE, totalRows, rows }, {
      headers: { "Cache-Control": "no-store, max-age=0" },
    });
  } catch (error) {
    console.error("Admin records query failed:", error instanceof Error ? error.message : "unknown error");
    return Response.json({ error: "Supabase is temporarily unavailable. Try again shortly." }, {
      status: 503,
      headers: { "Cache-Control": "no-store" },
    });
  }
});
