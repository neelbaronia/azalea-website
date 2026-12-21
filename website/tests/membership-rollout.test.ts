import { afterEach, describe, expect, it, vi } from "vitest";
import { GET, dynamic } from "@/app/api/membership-rollout/route";
import { MEMBERSHIP_ACCESS_VERSION } from "@/lib/membership-rollout";

afterEach(() => vi.unstubAllEnvs());

describe("membership rollout deployment marker", () => {
  it.each(["0", "1"])("retains accounts regardless of the old cleanup flag (%s)", async flag => {
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "1234567890abcdef1234567890abcdef12345678");
    vi.stubEnv("PENDING_ACCOUNT_CLEANUP_PAUSED", flag);
    const response = await GET();
    expect(dynamic).toBe("force-dynamic");
    expect(response.headers.get("Cache-Control")).toBe("no-store, max-age=0");
    expect(await response.json()).toEqual({
      cleanup_paused: true,
      pending_account_policy: "retain",
      commit: "1234567890abcdef1234567890abcdef12345678",
      access_version: MEMBERSHIP_ACCESS_VERSION,
    });
  });
});
