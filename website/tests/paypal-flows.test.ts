import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as start } from "@/app/api/paypal/checkout/route";
import { POST as activate } from "@/app/api/paypal/activate/route";
import { POST as cancel } from "@/app/api/paypal/cancel/route";
import { POST as refresh } from "@/app/api/paypal/refresh/route";
import { GET as approval } from "@/app/api/paypal/return/route";
import { POST as webhook } from "@/app/api/paypal/webhook/route";
import { POST as stripeCheckout } from "@/app/api/stripe/checkout/route";
import { POST as portal } from "@/app/api/stripe/portal/route";
import { type PayPalRow, paidPeriod } from "@/lib/paypal-membership";
import { type PayPalSubscription } from "@/lib/paypal";

const f = vi.hoisted(() => ({
  session: vi.fn(), access: vi.fn(), locked: vi.fn(), release: vi.fn(),
  update: vi.fn(), insert: vi.fn(), ledger: vi.fn(), updateUser: vi.fn(),
  signed: vi.fn(), enabled: vi.fn(), get: vi.fn(), sales: vi.fn(),
  start: vi.fn(), activate: vi.fn(), cancel: vi.fn(), verify: vi.fn(),
  sessions: vi.fn(), expire: vi.fn(), subs: vi.fn(), portal: vi.fn(),
}));
vi.mock("stripe", () => ({ default: class {
  customers = { retrieve: f.verify };
  billingPortal = { sessions: { create: f.portal } };
  checkout = { sessions: { list: f.sessions, expire: f.expire } };
  subscriptions = { list: f.subs };
} }));
vi.mock("@/lib/paypal", () => ({
  paypalEnabled: f.enabled, getPayPalSubscription: f.get, getPayPalTransactions: f.sales,
  createPayPalSubscription: f.start, activatePayPalSubscription: f.activate,
  getApprovalUrl: () => "https://www.sandbox.paypal.com/approve", cancelPayPalSubscription: f.cancel,
  verifyPayPalWebhook: f.signed,
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: f.session }, rpc: f.access }),
}));
let row: PayPalRow | null;
let stripeCustomer: string | null;
let paidRows: object[] = [];
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: f.locked, auth: { admin: { updateUserById: f.updateUser } },
    from(table: string) {
      const result = () => ({ data: table === "profiles" ? { stripe_customer_id: stripeCustomer } : row, error: null });
      const query = {
        select: () => query, delete: () => { f.release(); return query; }, eq: () => query,
        order: () => query, not: () => query, limit: () => query, in: () => ({ data: paidRows, error: null }),
        maybeSingle: result, single: result,
        upsert: f.ledger, insert: f.insert, update: (data: object) => { f.update(data); return query; },
      };
      return query;
    },
  }),
}));
const id = "I-SUB01";
const site = "https://www.azalea-labs.com";
const now = Date.parse("2026-12-21T12:00:00Z");
const time = "2026-12-20T14:30:00.000Z";
const end = "2027-01-20T14:30:00.000Z";
const sale = { id: "TX1", time, status: "COMPLETED", amount_with_breakdown: { gross_amount: { currency_code: "USD", value: "9.00" } } };
const membership: PayPalRow = {
  user_id: "reader", paypal_subscription_id: id, paypal_plan_id: "P-MONTHLY", paypal_status: "APPROVED",
  status: "incomplete", created_at: time,
};
const active: PayPalSubscription = {
  id, status: "ACTIVE", custom_id: "reader", plan_id: "P-MONTHLY", billing_info: { next_billing_time: end },
};
const req = (body: unknown = { subscriptionId: id }, origin = site) => new Request(site + "/api/paypal", {
  method: "POST", headers: { origin, "Content-Type": "application/json" }, body: JSON.stringify(body),
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(Date, "now").mockReturnValue(now);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_example");
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", site);
  row = { ...membership };
  stripeCustomer = null;
  paidRows = [];
  f.enabled.mockReturnValue(true);
  f.signed.mockResolvedValue(true);
  f.session.mockResolvedValue({ data: { user: { id: "reader" } } });
  f.locked.mockResolvedValue({ data: true });
  f.access.mockResolvedValue({ data: { has_access: false, source: null, expires_at: null } });
  f.get.mockResolvedValue(active);
  f.start.mockResolvedValue({ ...active, status: "APPROVAL_PENDING" });
  f.sales.mockResolvedValue([sale]);
  f.verify.mockResolvedValue({ metadata: { supabase_user_id: "reader" } });
  f.sessions.mockResolvedValue({ data: [{ id: "cs_tab", mode: "subscription", customer: "cus_reader", client_reference_id: "reader" }] });
  f.subs.mockResolvedValue({ data: [] });
  for (const mock of [f.insert, f.ledger, f.updateUser]) mock.mockResolvedValue({ error: null });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe("authorization and checkout", () => {
  it("redirects a PayPal return only to the confirmation page, without a charge", async () => {
    const result = await approval(new Request(site + "/api/paypal/return?subscription_id=" + id + "&to=https://bad.test"));
    expect(result.headers.get("location")).toBe(site + "/subscribe?paypal=confirm&subscription_id=" + id);
    expect(f.activate).not.toHaveBeenCalled();
  });
  it("requires configuration, a same-origin POST, an authenticated user and a lock", async () => {
    f.enabled.mockReturnValueOnce(false);
    expect((await start(req())).status).toBe(503);
    expect((await activate(req({}, "https://bad.test"))).status).toBe(403);
    f.session.mockResolvedValueOnce({ data: { user: null } });
    expect((await start(req())).status).toBe(401);
    f.locked.mockResolvedValueOnce({ data: false });
    expect((await start(req())).status).toBe(409);
    expect(f.start).not.toHaveBeenCalled();
    expect(f.activate).not.toHaveBeenCalled();
  });
  it("creates a pending record only for the authenticated user and reuses idempotency on a retry", async () => {
    row = null;
    for (let i=0; i<2; i++) {
      expect(await (await start(req({ userId: "other" }))).json()).toEqual({ url: "https://www.sandbox.paypal.com/approve" });
    }
    expect(f.start.mock.calls[0][0].requestId).toBe(f.start.mock.calls[1][0].requestId);
    expect(f.insert).toHaveBeenCalledWith(expect.objectContaining({ status: "incomplete", user_id: "reader", paypal_subscription_id: id }));
    expect(f.updateUser).not.toHaveBeenCalled();
  });
  it("resumes an approved checkout without activating it", async () => {
    f.get.mockResolvedValue({ ...active, status: "APPROVED" });
    expect((await (await start(req())).json()).url).toContain("paypal=confirm");
    expect(f.start).not.toHaveBeenCalled();
    expect(f.activate).not.toHaveBeenCalled();
  });
  it("protects grandfathered accounts and both providers from a second subscription", async () => {
    f.access.mockResolvedValueOnce({ data: { has_access: true, source: "grandfathered", expires_at: null } });
    expect((await (await start(req())).json()).url).toBe("/account");
    for (const current of [{ status: "past_due" }, { status: "incomplete", paypal_status: "ACTIVATING" }, { status: "paused", paypal_status: "SUSPENDED" }]) {
      paidRows = [current];
      expect((await (await activate(req())).json()).url).toBe("/account");
      expect((await (await stripeCheckout()).json()).url).toBe("/account");
    }
    expect(f.activate).not.toHaveBeenCalled();
    expect(f.start).not.toHaveBeenCalled();
  });
  it("rejects a different local user or provider identity before mutation", async () => {
    row!.user_id = "other";
    expect((await cancel(req())).status).toBe(409);
    expect(f.get).not.toHaveBeenCalled();
    row!.user_id = "reader";
    f.get.mockResolvedValue({ ...active, custom_id: "other" });
    expect((await refresh(req())).status).toBe(503);
    expect(f.cancel).not.toHaveBeenCalled();
    expect(f.update).not.toHaveBeenCalled();
  });
  it("expires the prior Stripe tab before activation, then verifies a paid period", async () => {
    stripeCustomer = "cus_reader";
    f.get.mockResolvedValueOnce({ ...active, status: "APPROVED" });
    expect((await (await activate(req())).json()).url).toBe("/account");
    expect(f.expire).toHaveBeenCalledWith("cs_tab");
    expect(f.expire.mock.invocationCallOrder[0]).toBeLessThan(f.activate.mock.invocationCallOrder[0]);
    expect(f.update).toHaveBeenCalledWith({ paypal_status: "ACTIVATING" });
    expect(f.update).toHaveBeenCalledWith(expect.objectContaining({ status: "active", current_period_end: end }));
    expect(f.release).toHaveBeenCalledOnce();
  });
  it("blocks activation if Stripe already processed a charge or the session could not be closed", async () => {
    stripeCustomer = "cus_reader";
    f.get.mockResolvedValue({ ...active, status: "APPROVED" });
    f.subs.mockResolvedValue({ data: [{ status: "active" }] });
    expect((await (await activate(req())).json()).url).toBe("/account");
    f.expire.mockRejectedValue(new Error("already paid"));
    expect((await activate(req())).status).toBe(503);
    expect(f.activate).not.toHaveBeenCalled();
  });
  it("leaves an uncertain activation blocked until reconciliation", async () => {
    f.get.mockResolvedValue({ ...active, status: "APPROVED" });
    f.activate.mockRejectedValue(new Error("network timeout"));
    expect((await (await activate(req())).json()).url).toBe("/account?paypal=processing");
    expect(f.update).toHaveBeenCalledExactlyOnceWith({ paypal_status: "ACTIVATING" });
  });
  it("does not issue a billing portal session merely because a customer was created", async () => {
    stripeCustomer = "cus_reader";
    expect((await portal()).status).toBe(409);
    expect(f.portal).not.toHaveBeenCalled();
  });
  it("opens billing for an owned Stripe subscription", async () => {
    stripeCustomer = "cus_reader";
    paidRows = [{ stripe_subscription_id: "sub_reader", status: "past_due" }];
    f.portal.mockResolvedValueOnce({ url: "https://billing.stripe.com/session" });
    expect(await (await portal()).json()).toEqual({ url: "https://billing.stripe.com/session" });
    expect(f.portal).toHaveBeenCalledWith({ customer: "cus_reader", return_url: site + "/account" });
  });
  it("requires Stripe customer ownership for the billing portal", async () => {
    stripeCustomer = "cus_reader";
    f.verify.mockResolvedValue({ metadata: { supabase_user_id: "someone_else" } });
    expect((await portal()).status).toBe(503);
    expect(f.portal).not.toHaveBeenCalled();
  });
});

describe("renewals and reconciliation", () => {
  it("cancels only the authenticated subscription and honors its paid-through date", async () => {
    row = { ...membership, status: "active", paypal_status: "ACTIVE", current_period_start: time, current_period_end: end };
    f.get.mockResolvedValueOnce(active).mockResolvedValueOnce({ ...active, status: "CANCELLED", billing_info: {} });
    expect((await cancel(req())).status).toBe(200);
    expect(f.cancel).toHaveBeenCalledWith(id);
    expect(f.update).toHaveBeenCalledWith(expect.objectContaining({ status: "active", cancel_at_period_end: true, current_period_end: end }));
  });
  it("never grants access for a mandate without a successful payment", async () => {
    f.sales.mockResolvedValue([]);
    expect((await (await refresh(req())).json()).url).toContain("processing");
    expect(f.update).toHaveBeenCalledWith(expect.objectContaining({ status: "incomplete", current_period_end: null }));
    expect(f.updateUser).not.toHaveBeenCalled();
  });
  it("rejects unsigned events and retries provider failures", async () => {
    f.signed.mockResolvedValueOnce(false);
    expect((await webhook(req())).status).toBe(400);
    expect(f.get).not.toHaveBeenCalled();
    f.get.mockRejectedValue(new Error("temporary failure"));
    expect((await webhook(req({ event_type: "BILLING.SUBSCRIPTION.UPDATED", resource: { id } }))).status).toBe(503);
    expect(f.release).toHaveBeenCalledOnce();
  });
  it("handles duplicate sale webhooks using current provider state and the same sale id", async () => {
    const event = { event_type: "PAYMENT.SALE.COMPLETED", resource: { billing_agreement_id: id, id: "TX1", create_time: time } };
    for (let i=0; i<2; i++) expect((await webhook(req(event))).status).toBe(200);
    expect(f.ledger).toHaveBeenCalledWith([expect.objectContaining({ amount_cents: 900, sale_id: "TX1" })], { onConflict: "sale_id" });
    f.sales.mockResolvedValue([]);
    expect((await webhook(req(event))).status).toBe(503);
  });
  it("honors a refund even after a repeated activation event", async () => {
    f.sales.mockResolvedValue([{ ...sale, status: "REFUNDED" }]);
    expect((await webhook(req({ event_type: "BILLING.SUBSCRIPTION.ACTIVATED", resource: { id } }))).status).toBe(200);
    expect(f.update).toHaveBeenCalledWith(expect.objectContaining({ status: "incomplete", current_period_end: null }));
    expect(f.ledger).toHaveBeenCalledWith([expect.objectContaining({ reversed: true })], expect.anything());
  });
  it("does not extend a prior cycle on failed renewals and handles a short month", () => {
    const old = { ...membership, current_period_start: time, current_period_end: end };
    expect(paidPeriod(old, { ...active, billing_info: { next_billing_time: "2027-02-20" } }, [sale], Date.parse(end))?.paid).toBe(false);
    expect(paidPeriod(membership, { ...active, billing_info: {} }, [{ ...sale, time: "2027-01-31T12:00:00Z" }], Date.parse("2027-02-01"))?.end).toBe("2027-02-28T12:00:00.000Z");
  });
});
