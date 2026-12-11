import { NextRequest, NextResponse } from "next/server";
import { ADMIN_SESSION_COOKIE, isValidAdminSession } from "@/lib/admin-auth";

export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store, max-age=0" };
const ALLOWED_DATASETS = new Set(["consents", "activity"]);

export async function GET(request: NextRequest) {
  const session = request.cookies.get(ADMIN_SESSION_COOKIE)?.value;
  if (!isValidAdminSession(session)) {
    return NextResponse.json({ error: "Admin sign-in required." }, { status: 401, headers: noStore });
  }

  const dataset = request.nextUrl.searchParams.get("dataset") ?? "";
  if (!ALLOWED_DATASETS.has(dataset)) {
    return NextResponse.json({ error: "Choose a valid dataset." }, { status: 400, headers: noStore });
  }

  const supabaseUrl = process.env.SUPABASE_URL?.trim().replace(/\/$/, "");
  const apiToken = process.env.ADMIN_API_TOKEN?.trim();
  if (!supabaseUrl || !apiToken) {
    return NextResponse.json(
      { error: "Admin data access is not configured. Set SUPABASE_URL and ADMIN_API_TOKEN." },
      { status: 503, headers: noStore },
    );
  }

  const requestedPage = Number(request.nextUrl.searchParams.get("page") ?? "0");
  const page = Number.isSafeInteger(requestedPage) ? Math.max(0, requestedPage) : 0;
  const search = (request.nextUrl.searchParams.get("user") ?? "").trim().slice(0, 128);

  try {
    const upstream = await fetch(`${supabaseUrl}/functions/v1/admin-records`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-admin-token": apiToken,
      },
      body: JSON.stringify({ dataset, page, user: search }),
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    const data = await upstream.json();
    return NextResponse.json(data, { status: upstream.status, headers: noStore });
  } catch (error) {
    console.error("Admin data service failed:", error instanceof Error ? error.message : "unknown error");
    return NextResponse.json({ error: "Could not reach the Supabase records service." }, { status: 503, headers: noStore });
  }
}
