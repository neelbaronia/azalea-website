import { describe, expect, it, vi } from "vitest";
import { getMembershipAccess, MembershipAccessError } from "@/lib/membership-access";

const NOW = Date.parse("2026-11-01T12:00:00Z");

describe("current-user membership RPC", () => {
  it.each(["grandfathered", "subscription"] as const)("accepts %s access without passing a user ID", async (source) => {
    const rpc = vi.fn(async () => ({ data: { has_access: true, source, expires_at: null }, error: null }));
    const client = { rpc } as unknown as Parameters<typeof getMembershipAccess>[0];
    expect(await getMembershipAccess(client, NOW)).toEqual({ has_access: true, source, expires_at: null });
    expect(rpc).toHaveBeenCalledWith("get_membership_access");
  });

  it("accepts explicit denial and future expiry", async () => {
    for (const data of [
      { has_access: false, source: null, expires_at: null },
      { has_access: true, source: "subscription", expires_at: "2026-11-02T00:00:00Z" },
    ]) {
      const client = { rpc: async () => ({ data, error: null }) } as unknown as Parameters<typeof getMembershipAccess>[0];
      expect(await getMembershipAccess(client, NOW)).toEqual(data);
    }
  });

  it.each([
    null,
    [],
    { has_access: true, source: null, expires_at: null },
    { has_access: false, source: "grandfathered", expires_at: null },
    { has_access: false, source: null, expires_at: "2026-11-02T00:00:00Z" },
    { has_access: true, source: "grandfathered", expires_at: "not a date" },
    { has_access: true, source: "grandfathered", expires_at: "2026-11-01T12:00:00Z" },
    { has_access: true, source: "grandfathered", expires_at: "2026-10-31T00:00:00Z" },
  ])("fails closed for malformed or expired RPC data: %j", async (data) => {
    const client = { rpc: async () => ({ data, error: null }) } as unknown as Parameters<typeof getMembershipAccess>[0];
    await expect(getMembershipAccess(client, NOW)).rejects.toBeInstanceOf(MembershipAccessError);
  });

  it("fails closed on a query error even if data is also present", async () => {
    const client = { rpc: async () => ({ data: { has_access: false, source: null, expires_at: null }, error: { code: "timeout" } }) } as unknown as Parameters<typeof getMembershipAccess>[0];
    await expect(getMembershipAccess(client, NOW)).rejects.toBeInstanceOf(MembershipAccessError);
  });
});
