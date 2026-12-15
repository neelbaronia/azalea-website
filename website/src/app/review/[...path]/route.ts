import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { gate } from "./gate";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Context = { params: Promise<{ path: string[] }> };
const cookie = "azalea_review";
const lifetime = 12 * 60 * 60;
const headers = {
  "Cache-Control": "private, no-store, max-age=0",
  "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy": "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; style-src 'self' 'unsafe-inline'; form-action 'self'",
};
const html = { ...headers, "Content-Type": "text/html; charset=utf-8" };
const empty = (status: number) => new Response(null, { status, headers });

function matches(a: string, b: string) {
  const hash = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(hash(a), hash(b));
}

function config(invite: string) {
  const id = process.env.AUDIO_REVIEW_ID;
  const password = process.env.AUDIO_REVIEW_PASSWORD;
  const key = process.env.AUDIO_REVIEW_SESSION_KEY;
  const source = process.env.AUDIO_REVIEW_SOURCE;
  const token = process.env.AUDIO_REVIEW_SOURCE_KEY;
  if (!id || !/^[\w-]{16,80}$/.test(id) || !matches(id, invite) ||
      !password || !key || key.length < 32 || !token ||
      !source || !/^[a-z0-9-]+\.vercel\.app$/.test(source)) return;
  return { id, password, key, source, token };
}

type Room = NonNullable<ReturnType<typeof config>>;

function sign(room: Room, expires: number) {
  const sig = createHmac("sha256", room.key)
    .update(JSON.stringify([room.id, room.password, expires]))
    .digest("base64url");
  return expires + "." + sig;
}

function authorized(req: NextRequest, room: Room) {
  const session = req.cookies.get(cookie)?.value;
  if (!session) return false;
  const expires = Number(session.split(".")[0]);
  return Number.isSafeInteger(expires) && Date.now() < expires && matches(session, sign(room, expires));
}

// Limit repeated failures per client on each warm instance. The random invitation
// is also required and is never listed on the main site.
const attempts = new Map<string, { count: number; until: number }>();

export async function POST(req: NextRequest, context: Context) {
  const { path } = await context.params;
  const room = config(path[0]);
  if (!room || path.length !== 2 || path[1] !== "listen") return empty(404);
  if (req.headers.get("sec-fetch-site") === "cross-site") return empty(403);
  if (req.headers.get("content-type")?.split(";")[0] !== "application/x-www-form-urlencoded") return empty(415);
  if (Number(req.headers.get("content-length") ?? 0) > 2048) return empty(413);
  const ip = req.headers.get("x-real-ip") || "local";
  const now = Date.now();
  for (const [k, entry] of attempts) if (entry.until <= now) attempts.delete(k);
  const entry = attempts.get(ip) ?? { count: 0, until: now + 60000 };
  if (entry.count >= 6) {
    return new Response(gate("limited"), { status: 429, headers: { ...html, "Retry-After": "60" } });
  }
  const value = new URLSearchParams(await req.text()).get("password") ?? "";
  if (!matches(value, room.password)) {
    if (attempts.size < 2048) attempts.set(ip, { ...entry, count: entry.count + 1 });
    return new Response(gate("incorrect"), { status: 401, headers: html });
  }
  attempts.delete(ip);
  const base = "/review/" + room.id;
  const res = new NextResponse(null, { status: 303, headers: { ...headers, Location: base + "/listen" } });
  res.cookies.set(cookie, sign(room, now + lifetime * 1000), {
    path: base, httpOnly: true, secure: process.env.NODE_ENV === "production",
    sameSite: "lax", maxAge: lifetime,
  });
  return res;
}

const filePattern = /^(?:books\.json|room\.(?:js|css)|mark\.webp|audio\/[\w-]+\.mp3|covers\/[\w-]+\.(?:jpg|webp)|cues\/[\w-]+\.json|fonts\/[\w-]+\.(?:woff2|txt))$/;

export async function GET(req: NextRequest, context: Context) {
  const { path } = await context.params;
  const room = config(path[0]);
  if (!room) return empty(404);
  const page = path.length === 2 && path[1] === "listen";
  if (!authorized(req, room)) {
    return page ? new Response(gate(), { headers: html }) : empty(401);
  }
  const file = page ? "index.html" : path.slice(1).join("/");
  if (!page && !filePattern.test(file)) return empty(404);
  // Only forward single audio ranges and our server credential. Keep redirects,
  // cookies and the private media origin out of browser responses.
  const requestHeaders = new Headers({
    "x-vercel-protection-bypass": room.token,
    "accept-encoding": "identity",
  });
  const range = req.headers.get("range");
  if (range && file.startsWith("audio/")) {
    if (!/^bytes=(?:\d+-\d*|-\d+)$/.test(range)) return empty(416);
    requestHeaders.set("range", range);
  }
  try {
    const response = await fetch("https://" + room.source + "/" + file, {
      method: req.method, headers: requestHeaders, cache: "no-store", redirect: "error",
    });
    if (![200, 206, 416].includes(response.status)) {
      await response.body?.cancel();
      return empty(response.status === 404 ? 404 : 502);
    }
    const outgoing = new Headers(headers);
    for (const name of ["content-type", "accept-ranges", "content-range", "content-length"]) {
      if (name === "content-length" && response.headers.has("content-encoding")) continue;
      const value = response.headers.get(name);
      if (value) outgoing.set(name, value);
    }
    return new Response(response.body, { status: response.status, headers: outgoing });
  } catch {
    return empty(502);
  }
}

export const HEAD = GET;
