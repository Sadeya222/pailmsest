import { NextRequest, NextResponse } from "next/server";
import {
  ADMIN_SESSION_COOKIE,
  ADMIN_SESSION_MAX_AGE_SECONDS,
  createAdminSession,
  isAdminConfigured,
  isValidAdminSession,
  verifyAdminPassword,
} from "@/lib/admin-auth";

export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store, max-age=0" };
const loginFailures = new Map<string, { count: number; resetAt: number }>();
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const MAX_LOGIN_FAILURES = 10;

function clientKey(request: NextRequest) {
  return request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
}

export async function GET(request: NextRequest) {
  return NextResponse.json(
    {
      configured: isAdminConfigured(),
      authenticated: isValidAdminSession(request.cookies.get(ADMIN_SESSION_COOKIE)?.value),
    },
    { headers: noStore },
  );
}

export async function POST(request: NextRequest) {
  if (!isAdminConfigured()) {
    return NextResponse.json(
      { error: "Admin sign-in is not configured. Set ADMIN_PASSWORD and ADMIN_SESSION_SECRET." },
      { status: 503, headers: noStore },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400, headers: noStore });
  }

  const candidate = body && typeof body === "object" && "password" in body
    ? (body as { password?: unknown }).password
    : undefined;
  const key = clientKey(request);
  const now = Date.now();
  const current = loginFailures.get(key);
  const failures = current && current.resetAt > now ? current : { count: 0, resetAt: now + LOGIN_WINDOW_MS };
  if (failures.count >= MAX_LOGIN_FAILURES) {
    return NextResponse.json({ error: "Too many attempts. Try again in 15 minutes." }, {
      status: 429,
      headers: { ...noStore, "Retry-After": String(Math.max(1, Math.ceil((failures.resetAt - now) / 1000))) },
    });
  }
  if (!verifyAdminPassword(candidate)) {
    failures.count += 1;
    loginFailures.set(key, failures);
    if (loginFailures.size > 5_000) {
      for (const [ip, entry] of loginFailures) if (entry.resetAt <= now) loginFailures.delete(ip);
    }
    return NextResponse.json({ error: "Incorrect password." }, { status: 401, headers: noStore });
  }
  loginFailures.delete(key);

  const response = NextResponse.json({ authenticated: true }, { headers: noStore });
  response.cookies.set(ADMIN_SESSION_COOKIE, createAdminSession(), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/api/admin",
    maxAge: ADMIN_SESSION_MAX_AGE_SECONDS,
  });
  return response;
}

export async function DELETE() {
  const response = NextResponse.json({ authenticated: false }, { headers: noStore });
  response.cookies.set(ADMIN_SESSION_COOKIE, "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/api/admin",
    maxAge: 0,
  });
  return response;
}
