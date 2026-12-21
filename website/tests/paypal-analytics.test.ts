import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  enabled: vi.fn(), from: vi.fn(), charges: vi.fn(), subscribers: vi.fn(),
}));
vi.mock("@/lib/paypal", () => ({ paypalEnabled: mocks.enabled }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({
  from: mocks.from, auth: { admin: { listUsers: async () => ({ data: { users: [] } }) } },
}) }));
vi.mock("stripe", () => ({ default: class {
  charges = { list: mocks.charges };
  subscriptions = { list: mocks.subscribers };
} }));

function query() {
  return {
    select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), not: vi.fn().mockReturnThis(),
    lt: vi.fn().mockReturnThis(), gt: vi.fn().mockReturnThis(), gte: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(),
    data: [], count: 2, error: null,
  };
}
const now = "2026-12-21T15:00:00.000Z";
const sales = query();
const subscriptions = query();
const pages = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("ANALYTICS_API_SECRET", "test");
  vi.useFakeTimers({ now: Date.parse(now) });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", async () => Response.json([]));
  mocks.enabled.mockReturnValue(true);
  mocks.charges.mockResolvedValue({ data: [{ status: "succeeded", amount: 900 }], has_more: false });
  mocks.subscribers.mockResolvedValue({ data: [{ id: "sub_1" }], has_more: false });
  pages.mockReset().mockReturnValue({ data: [] })
    .mockReturnValueOnce({ data: [{ sale_id: "a", amount_cents: 900 }] })
    .mockReturnValueOnce({ data: [{ sale_id: "b", amount_cents: 900 }] });
  mocks.from.mockImplementation(table => {
    if (table === "paypal_sales") return { ...sales, ...pages() };
    return table === "subscriptions" ? subscriptions : query();
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function report(period = "monthly") {
  const { GET } = await import("@/app/api/analytics/route");
  const result = await GET(new NextRequest("https://example.test/api/analytics?period=" + period, {
    headers: { "x-analytics-secret": "test" },
  }));
  expect(result.status).toBe(200);
  return result.json();
}

it("combines all nonreversed sales pages and only current PayPal memberships with Stripe", async () => {
  const result = await report();
  expect(result.active_subscribers).toBe(3);
  expect(result.revenue).toEqual({ gross: 27, royalty_pool: 13.5, royalty_rate: 0.5 });
  expect(sales.gt.mock.calls).toEqual([["sale_id", "a"], ["sale_id", "b"]]);
  expect(sales.eq).toHaveBeenCalledWith("reversed", false);
  expect(sales.gte).toHaveBeenCalledWith("paid_at", "2026-12-01T00:00:00.000Z");
  expect(sales.lt).toHaveBeenCalledWith("paid_at", "2027-01-01T00:00:00.000Z");
  expect(subscriptions.not).toHaveBeenCalledWith("paypal_subscription_id", "is", null);
  expect(subscriptions.eq).toHaveBeenCalledWith("status", "active");
  expect(subscriptions.gt).toHaveBeenCalledWith("current_period_end", now);
});

it("preserves daily royalty proration when only PayPal responds", async () => {
  mocks.charges.mockRejectedValue(new Error("offline"));
  mocks.subscribers.mockRejectedValue(new Error("offline"));
  const result = await report("daily");
  expect(result.revenue.gross).toBeCloseTo(18 / 31);
  expect(result.revenue.royalty_pool).toBeCloseTo(9 / 31);
  expect(result.active_subscribers).toBe(2);
});

it("preserves Stripe totals when PayPal queries fail", async () => {
  pages.mockReset().mockReturnValue({ error: { code: "timeout" } });
  subscriptions.gt.mockRejectedValueOnce(new Error("offline"));
  const result = await report();
  expect(result.revenue.gross).toBe(9);
  expect(result.active_subscribers).toBe(1);
});

it("keeps Stripe-only deployments independent of PayPal tables", async () => {
  mocks.enabled.mockReturnValue(false);
  const result = await report();
  expect(result.revenue.gross).toBe(9);
  expect(result.active_subscribers).toBe(1);
  expect(mocks.from).not.toHaveBeenCalledWith("paypal_sales");
  expect(mocks.from).not.toHaveBeenCalledWith("subscriptions");
});
