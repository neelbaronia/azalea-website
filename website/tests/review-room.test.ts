import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET, POST } from "@/app/review/[...path]/route";

const invite = "example-invite-for-test";
const base = "https://example.org/review/" + invite + "/";
const context = (asset = "listen") => ({
  params: Promise.resolve({ path: [invite, ...asset.split("/")] }),
});
const source = vi.fn();
beforeEach(() => {
  vi.stubEnv("AUDIO_REVIEW_ID", invite);
  vi.stubEnv("AUDIO_REVIEW_PASSWORD", "example password");
  vi.stubEnv("AUDIO_REVIEW_SESSION_KEY", "k".repeat(40));
  vi.stubEnv("AUDIO_REVIEW_SOURCE", "example.vercel.app");
  vi.stubEnv("AUDIO_REVIEW_SOURCE_KEY", "source-credential");
  vi.stubGlobal("fetch", source);
});
afterEach(() => {
  source.mockReset();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function submit(password: string, ip = "localhost") {
  return POST(new NextRequest(base + "listen", {
    method: "POST", body: new URLSearchParams({ password }), headers: { "x-real-ip": ip },
  }), context());
}

function asset(file: string, cookie = "", range = "") {
  return GET(new NextRequest(base + file, { headers: { cookie, range } }), context(file));
}

it("keeps the page and media private until authentication", async () => {
  const form = await asset("listen");
  expect(form.headers.get("cache-control")).toContain("no-store");
  const html = await form.text();
  expect(html).toContain('type="password"');
  expect(html).not.toMatch(/example password|source-credential|vercel\.app/);
  expect((await submit("EXAMPLE PASSWORD")).status).toBe(401);
  for (const path of ["audio/name.mp3", "cues/name.json", "books.json", "room.js", "covers/name.jpg"]) {
    expect((await asset(path, "azalea_review=1", "bytes=1-10")).status).toBe(401);
  }
  expect(source).not.toHaveBeenCalled();
  vi.stubEnv("AUDIO_REVIEW_ID", "different-invitation");
  expect((await asset("listen")).status).toBe(404);
  vi.stubEnv("AUDIO_REVIEW_SOURCE_KEY", "");
  expect((await submit("example password")).status).toBe(404);
});

it("scopes the session to one review, validates its signature and expires it", async () => {
  vi.useFakeTimers();
  const result = await submit("example password");
  expect(result.status).toBe(303);
  const cookie = result.headers.get("set-cookie")!;
  expect(cookie).toContain("HttpOnly");
  expect(cookie).toContain("Path=/review/" + invite);
  const session = cookie.split(";")[0];
  expect((await asset("books.json", session + "changed")).status).toBe(401);
  vi.advanceTimersByTime(12 * 60 * 60 * 1000);
  expect((await asset("books.json", session)).status).toBe(401);
  expect(source).not.toHaveBeenCalled();
});

it("streams only approved assets, preserving ranges without relaying cookies or source headers", async () => {
  const session = (await submit("example password")).headers.get("set-cookie")!.split(";")[0];
  expect((await asset("private.txt", session)).status).toBe(404);
  expect((await asset("audio/name.mp3", session, "bytes=1-2,5-6")).status).toBe(416);
  expect(source).not.toHaveBeenCalled();
  source.mockResolvedValue(new Response("abc", {
    status: 206, headers: { "content-range": "bytes 1-3/8", "set-cookie": "private", "x-secret": "secret" },
  }));
  const res = await asset("audio/name.mp3", session, "bytes=1-3");
  expect(res.status).toBe(206);
  expect(res.headers.get("content-range")).toBe("bytes 1-3/8");
  expect(res.headers.has("set-cookie")).toBe(false);
  expect(res.headers.has("x-secret")).toBe(false);
  expect(await res.text()).toBe("abc");
  const [url, options] = source.mock.calls[0];
  expect(url).toBe("https://example.vercel.app/audio/name.mp3");
  expect(options.headers.get("range")).toBe("bytes=1-3");
  expect(options.headers.has("cookie")).toBe(false);
  expect(options.redirect).toBe("error");
});

it("slows repeated password guesses and recovers after the cooldown", async () => {
  vi.useFakeTimers();
  for (let i = 0; i < 6; i++) expect((await submit("guess", "test-ip")).status).toBe(401);
  expect((await submit("guess", "test-ip")).status).toBe(429);
  vi.advanceTimersByTime(61000);
  expect((await submit("example password", "test-ip")).status).toBe(303);
});
