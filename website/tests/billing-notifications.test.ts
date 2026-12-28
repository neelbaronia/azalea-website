import type Stripe from "stripe";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Admin } from "@/lib/billing";
import { sendBillingNotifications } from "@/lib/billing-notifications";
import { GET } from "@/app/api/cron/billing-notifications/route";

const now = 1798488000;
const user = "00000000-0000-4000-8000-000000000001";
const session = {
  id: "cs_live_example", mode: "subscription", customer: "cus_reader", client_reference_id: user,
  livemode: true, metadata: { azalea_flow: "membership_v1" },
  created: now - 3600, expires_at: now + 23 * 3600, status: "open", payment_status: "unpaid",
  subscription: null, payment_intent: null,
  line_items: { has_more: false, data: [{ price: { id: "price_azalea" }, quantity: 1 }] },
};

function fixture(rows: object[] = [session], events: object[] = []) {
  const rpc = vi.fn().mockResolvedValue({ data: "queued", error: null });
  const retrieve = vi.fn().mockResolvedValue(rows[0]);
  const subscriptions = vi.fn().mockResolvedValue({ data: [], has_more: false });
  const stripe = {
    checkout: { sessions: { list: () => rows, retrieve } },
    subscriptions: { list: subscriptions }, events: { list: () => events },
  } as unknown as Stripe;
  const run = () => sendBillingNotifications(stripe, { rpc } as unknown as Admin, "price_azalea", now);
  return { rpc, retrieve, subscriptions, run };
}

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("checkout recovery", () => {
  it("queues a reminder at one hour and never passes a session URL or raw token to storage", async () => {
    const { run, rpc } = fixture();
    expect(await run()).toEqual({ reminder: 1, failed: 0, abandoned: 0 });
    expect(rpc).toHaveBeenCalledWith("notify_billing_event", {
      p_kind: "reminder", p_user: user, p_customer: "cus_reader", p_key: expect.stringMatching(/^[a-f0-9]{64}$/),
      p_code: null, p_occurred_at: new Date(session.created * 1000).toISOString(),
    });
    const previous = rpc.mock.calls[0];
    rpc.mockResolvedValue({ data: "duplicate", error: null });
    expect((await run()).reminder).toBe(0);
    expect(rpc.mock.calls[1]).toEqual(previous);
  });

  it.each([
    { created: now - 3599 }, { status: "complete" }, { status: "expired" }, { expires_at: now - 1 },
    { payment_status: "paid" }, { mode: "payment" }, { livemode: false }, { client_reference_id: null },
    { subscription: "sub" }, { metadata: {} }, { line_items: { data: [] } }, { customer: null },
  ])("ignores ineligible sessions %j", async override => {
    const f = fixture([{ ...session, ...override }]);
    await f.run();
    expect(f.rpc).not.toHaveBeenCalled();
  });

  it("waits for expiry before reporting abandonment", async () => {
    const f = fixture([{ ...session, status: "expired", created: now - 86410, expires_at: now - 10 }]);
    expect((await f.run()).abandoned).toBe(1);
    expect(f.rpc).toHaveBeenCalledWith("notify_billing_event", expect.objectContaining({ p_kind: "abandoned" }));
  });

  it("ignores superseded checkouts", async () => {
    const f = fixture([{ ...session, id: "new", created: now - 30 }, session]);
    await f.run();
    expect(f.rpc).not.toHaveBeenCalled();
  });

  it.each(["active", "trialing", "incomplete", "past_due", "unpaid", "paused"])("suppresses live %s memberships before webhook sync", async status => {
    const f = fixture();
    f.subscriptions.mockResolvedValue({ data: [{ status }], has_more: false });
    await f.run();
    expect(f.rpc).not.toHaveBeenCalled();
  });

  it("rechecks whether the reader paid during the scan", async () => {
    const f = fixture();
    f.retrieve.mockResolvedValue({ ...session, status: "complete", payment_status: "paid" });
    await f.run();
    expect(f.rpc).not.toHaveBeenCalled();
  });

  it("classifies a real failure separately and suppresses checkout reminders", async () => {
    const invoice = {
      customer: "cus_reader", livemode: true, attempted: true, amount_due: 900,
      parent: { subscription_details: { subscription: "sub", metadata: { supabase_user_id: user } } },
      lines: { data: [{ pricing: { price_details: { price: "price_azalea" } } }] },
    };
    const f = fixture([session], [{
      type: "invoice.payment_failed", created: now - 200, livemode: true, id: "evt_failed", data: { object: invoice },
    }]);
    expect(await f.run()).toEqual({ reminder: 0, failed: 1, abandoned: 0 });
    expect(f.rpc).toHaveBeenCalledOnce();
    expect(f.rpc).toHaveBeenCalledWith("notify_billing_event", expect.objectContaining({
      p_kind: "failed", p_code: "invoice_payment_failed", p_user: user,
    }));
  });

  it("surfaces a queue failure for retries", async () => {
    const f = fixture();
    f.rpc.mockResolvedValue({ error: { message: "private" } });
    await expect(f.run()).rejects.toThrow("Mail queue failed");
  });
});

describe("billing notification endpoint", () => {
  it.each([
    ["production", "", "Bearer "], ["production", "one", ""], ["production", "one", "Bearer two"],
    ["preview", "one", "Bearer one"],
  ])("rejects unauthenticated and preview invocations", async (env, secret, authorization) => {
    vi.stubEnv("VERCEL_ENV", env);
    vi.stubEnv("CRON_SECRET", secret);
    expect((await GET(new Request("https://example.org/", { headers: { authorization } }))).status).toBe(401);
  });

  it("fails closed for missing production pricing", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("CRON_SECRET", "one");
    vi.stubEnv("STRIPE_PRICE_ID", "");
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await GET(new Request("https://example.org/", { headers: { authorization: "Bearer one" } }))).status).toBe(503);
  });
});
