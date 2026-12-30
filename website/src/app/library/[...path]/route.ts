import { createHmac, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type { NextRequest } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

type Context = { params: Promise<{ path: string[] }> };
const store = "https://zbhrx4uoixkbqoaq.private.blob.vercel-storage.com/books-v1/";
const sessionName = "__Secure-azalea-library";
const lifetime = 7 * 24 * 3600;
const common = {
  "Cache-Control": "private, no-store, max-age=0",
  "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet",
  "Referrer-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Resource-Policy": "same-origin",
};

function error(status: number) {
  return new Response(null, { status, headers: common });
}

const deriveKey = promisify(scrypt);

// Invite, per-code salt, scrypt digest and independent session signing key.
// Rotating the production setting also invalidates all previous sessions.
async function config(ctx: Context) {
  const { path } = await ctx.params;
  const [invite, salt, digest, secret] = (process.env.RIGHTS_LIBRARY_ACCESS || "").trim().split(":");
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  if (!token || !/^[\w-]{24}$/.test(invite) || !/^[a-f0-9]{32}$/.test(salt)
    || !/^[0-9a-f]{64}$/.test(digest)
    || !secret || secret.length < 40 || path.length !== 2 || path[0] !== invite) return;
  const resource = path[1];
  if (!/^(?:books|[nst]\d{2}(?:-[1-4])?\.pdf|s\d{2}\.epub)$/.test(resource)) return;
  const sign = (expires: string) => createHmac("sha256", secret)
    .update([invite, digest, expires].join(":")).digest("hex");
  return { invite, salt, digest, token, resource, sign };
}

function equal(a: string, b: string) {
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function gate(status = 200, initial = false) {
  const message = status === 429 ? "Please wait a minute before trying again."
    : !initial && status === 401 ? "That access code didn’t match. Please try again." : "";
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Private library · Azalea</title><link rel="icon" href="/azalea-icon.webp">
<style>
*{box-sizing:border-box}body{margin:0;background:#fbf9f4;color:#28241e;font:16px/1.5 system-ui,sans-serif}
main{width:min(400px,89%);margin:clamp(44px,16vh,180px) auto}header{display:flex;align-items:center;gap:9px;font:29px Georgia,serif;letter-spacing:-1px}
header span{width:36px;height:36px;background:#863852;mask:url(/azalea-labs-flower.webp) center/contain no-repeat}h1{font:normal clamp(38px,10vw,50px)/1.1 Georgia,serif;letter-spacing:-1.6px;margin:36px 0 12px}
p{color:#645e57;margin:0 0 28px}label{font-size:14px;font-weight:550}button,input{width:100%;border-radius:8px;padding:13px 15px;font:inherit}
input{border:1px solid #c8c2b6;margin:7px 0 14px;background:white;color:#26221c}button{background:#702841;border:0;color:white;font-weight:550;cursor:pointer}
button:hover{background:#452036}button:focus-visible,input:focus-visible{outline:2px solid #723657;outline-offset:3px}
small{display:block;margin-top:23px;color:#645e57}p[role]{font-size:14px;color:#962f28;margin:0 0 14px}
</style></head><body><main><header><span aria-hidden="true"></span>Azalea</header>
<h1>Rights library</h1><p>Enter your access code to browse the collection and open the books.</p>
<form method="post"><label for="code">Access code</label>
<input id="code" type="password" name="code" required maxlength="100" autocomplete="current-password" autocapitalize="none" spellcheck="false">
${message ? `<p role="alert">${message}</p>` : ""}
<button>Open library</button></form><small>Private collection · Please keep the books and access code confidential.</small>
</main></body></html>`, { status, headers: { ...common,
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  } });
}

export async function GET(req: NextRequest, ctx: Context) {
  const cfg = await config(ctx);
  if (!cfg) return error(404);
  const { sign, token, resource } = cfg;
  const [expires, signature] = (req.cookies.get(sessionName)?.value || "").split(".");
  if (!/^\d{13}$/.test(expires) || Number(expires) <= Date.now() || !signature || !equal(signature, sign(expires))) {
    return gate(resource === "books" ? 200 : 401, true);
  }

  const page = resource === "books";
  const range = page ? null : req.headers.get("range");
  if (range && !/^bytes=(?:\d+-\d*|-\d+)$/.test(range)) return error(416);
  const headers = new Headers({ Authorization: "Bearer " + token, "Accept-Encoding": "identity" });
  if (range) headers.set("Range", range);
  const upstream = await fetch(store + (page ? "shelf.html" : resource), {
    method: req.method, headers, cache: "no-store", redirect: "error", signal: req.signal,
  }).catch(() => null);
  if (!upstream) return error(502);
  if (!upstream.ok) {
    await upstream.body?.cancel();
    return error([404, 416].includes(upstream.status) ? upstream.status : 502);
  }

  const result = new Headers(common);
  if (page) {
    result.set("Content-Type", "text/html; charset=utf-8");
    result.set("Content-Security-Policy", "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  } else {
    const epub = resource.endsWith(".epub");
    result.set("Content-Type", epub ? "application/epub+zip" : "application/pdf");
    result.set("Content-Disposition", `${epub ? "attachment" : "inline"}; filename="${resource}"`);
    result.set("Accept-Ranges", "bytes");
    for (const name of ["Content-Length", "Content-Range", "ETag"]) {
      const value = upstream.headers.get(name);
      if (value) result.set(name, value);
    }
  }
  return new Response(upstream.body, { status: upstream.status, headers: result });
}

export const HEAD = GET;

// Bound repeated failures on each warm instance without storing submitted codes.
const failures = new Map<string, { until: number; count: number }>();
export async function POST(req: NextRequest, ctx: Context) {
  const cfg = await config(ctx);
  if (!cfg) return error(404);
  if (req.headers.get("origin") !== req.nextUrl.origin) return error(403);
  if (!req.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded")
    || Number(req.headers.get("content-length") || 0) > 512) return error(400);
  const form = new URLSearchParams(await req.text());
  const logout = form.get("action") === "logout";
  const now = Date.now();
  if (!logout) {
    const ip = req.headers.get("x-real-ip") || "unknown";
    let record = failures.get(ip);
    if (!record || record.until <= now) record = { until: now + 60000, count: 0 };
    if (record.count >= 10) return gate(429);
    const digest = await deriveKey((form.get("code") || "").trim(), cfg.salt, 32) as Buffer;
    if (!timingSafeEqual(digest, Buffer.from(cfg.digest, "hex"))) {
      if (failures.size >= 1024) failures.delete(failures.keys().next().value!);
      record.count++;
      failures.set(ip, record);
      return gate(401);
    }
    failures.delete(ip);
  }
  const prefix = "/library/" + cfg.invite + "/";
  const expiry = String(now + lifetime * 1000);
  const value = logout ? "" : expiry + "." + cfg.sign(expiry);
  return new Response(null, { status: 303, headers: {
    ...common, Location: prefix + (logout ? "books" : cfg.resource),
    "Set-Cookie": `${sessionName}=${value}; Secure; HttpOnly; SameSite=Lax; Path=${prefix}; Max-Age=${logout ? 0 : lifetime}`,
  } });
}
