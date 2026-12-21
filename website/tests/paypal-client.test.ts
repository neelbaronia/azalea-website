import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  activatePayPalSubscription, cancelPayPalSubscription, createPayPalSubscription,
  getApprovalUrl, getPayPalSubscription, getPayPalTransactions, paypalEnabled, verifyPayPalWebhook,
  type PayPalSubscription,
} from "@/lib/paypal";

const api = "https://api-m.sandbox.paypal.com/v1";
const fetchMock = vi.fn<typeof fetch>();
const token = { access_token: "sandbox-token" };
const checkout = { userId: "reader", requestId: "attempt-1", siteUrl: "https://www.example.com/" };
const cycle = {
  frequency: { interval_unit: "MONTH", interval_count: 1 }, tenure_type: "REGULAR", total_cycles: 0,
  pricing_scheme: { fixed_price: { currency_code: "USD", value: "9.00" } },
};
const plan = { id: "P-MONTHLY", status: "ACTIVE", billing_cycles: [cycle] };
const approval = "https://www.sandbox.paypal.com/webapps/billing/subscriptions?ba_token=sample";
const sub: PayPalSubscription = {
  id: "I-TEST", plan_id: plan.id, custom_id: checkout.userId,
  status: "APPROVAL_PENDING", links: [{ href: approval, rel: "approve" }],
};

function responses(...data: unknown[]) {
  for (const obj of data) fetchMock.mockResolvedValueOnce(Response.json(obj));
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("VERCEL_ENV", "preview");
  vi.stubEnv("SUPABASE_URL", "https://billing-test.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://billing-test.supabase.co");
  vi.stubEnv("PAYPAL_MODE", "sandbox");
  vi.stubEnv("PAYPAL_CLIENT_ID", "id");
  vi.stubEnv("PAYPAL_CLIENT_SECRET", "secret");
  vi.stubEnv("PAYPAL_PLAN_ID", plan.id);
  vi.stubEnv("PAYPAL_WEBHOOK_ID", "webhook-id");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("PayPal server client", () => {
  it.each(["PAYPAL_MODE", "PAYPAL_CLIENT_ID", "PAYPAL_CLIENT_SECRET", "PAYPAL_PLAN_ID", "PAYPAL_WEBHOOK_ID"])(
    "fails closed if %s is absent", async key => {
      vi.stubEnv(key, "");
      expect(paypalEnabled()).toBe(false);
      await expect(createPayPalSubscription(checkout)).rejects.toThrow("unavailable");
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("keeps sandbox approvals out of the production reader database", () => {
    vi.stubEnv("SUPABASE_URL", "https://axdlviqeffqkfsmiajyx.supabase.co");
    expect(paypalEnabled()).toBe(false);
  });

  it("only uses live credentials in production", async () => {
    expect(paypalEnabled()).toBe(true);
    vi.stubEnv("VERCEL_ENV", "production");
    expect(paypalEnabled()).toBe(false);
    vi.stubEnv("PAYPAL_MODE", "live");
    expect(paypalEnabled()).toBe(true);
    expect(getApprovalUrl(sub)).toBeNull();
    responses(token, sub);
    await getPayPalSubscription(sub.id);
    expect(fetchMock.mock.calls[0][0]).toBe("https://api-m.paypal.com/v1/oauth2/token");
    vi.stubEnv("VERCEL_ENV", "preview");
    expect(paypalEnabled()).toBe(false);
  });

  it("checks the plan and creates an idempotent, approval-only subscription bound to the reader", async () => {
    responses(token, plan, sub);
    expect(await createPayPalSubscription(checkout)).toEqual(sub);
    expect(getApprovalUrl(sub)).toBe(approval);
    expect(fetchMock.mock.calls.map(call => call[0])).toEqual([
      api + "/oauth2/token", api + "/billing/plans/P-MONTHLY", api + "/billing/subscriptions",
    ]);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({
      body: "grant_type=client_credentials", headers: { Authorization: "Basic aWQ6c2VjcmV0" },
    });
    const init = fetchMock.mock.calls[2][1]!;
    expect(init).toMatchObject({
      method: "POST", cache: "no-store", redirect: "error",
      headers: { Authorization: "Bearer sandbox-token", "PayPal-Request-Id": "attempt-1", Prefer: "return=representation" },
    });
    expect(JSON.parse(String(init.body))).toMatchObject({
      plan_id: plan.id, custom_id: checkout.userId, application_context: {
        return_url: checkout.siteUrl + "api/paypal/return",
        cancel_url: checkout.siteUrl + "subscribe?canceled=true",
        user_action: "CONTINUE", shipping_preference: "NO_SHIPPING",
      },
    });
  });

  it.each([
    { payment_preferences: { auto_bill_outstanding: true } },
    { status: "INACTIVE" }, { id: "P-OTHER" }, { billing_cycles: [] },
    { billing_cycles: [{ ...cycle, tenure_type: "TRIAL" }, cycle] },
    { billing_cycles: [{ ...cycle, frequency: { interval_unit: "MONTH", interval_count: 2 } }] },
    { billing_cycles: [{ ...cycle, pricing_scheme: { fixed_price: { value: "9.01", currency_code: "USD" } } }] },
    { billing_cycles: [{ ...cycle, pricing_scheme: { fixed_price: { value: "9.00", currency_code: "GBP" } } }] },
    { payment_preferences: { setup_fee: { value: "4.00" } } }, { taxes: { percentage: "2" } },
  ])("rejects wrong plan settings before checkout %j", async diff => {
    responses(token, { ...plan, ...diff });
    await expect(createPayPalSubscription(checkout)).rejects.toThrow("USD 9");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("rejects wrong owners, unsafe IDs, and wrong or overridden plans", async () => {
    await expect(getPayPalSubscription("../plans")).rejects.toThrow("Invalid");
    expect(fetchMock).not.toHaveBeenCalled();
    responses(token, plan, { ...sub, custom_id: "another" }, token, { ...sub, plan_overridden: true },
      token, { ...sub, plan_id: "P-OTHER" }, token, { ...sub, id: "I-OTHER" });
    await expect(createPayPalSubscription(checkout)).rejects.toThrow("owner");
    await expect(getPayPalSubscription(sub.id)).rejects.toThrow("Unexpected");
    await expect(getPayPalSubscription(sub.id)).rejects.toThrow("Unexpected");
    await expect(getPayPalSubscription(sub.id)).rejects.toThrow("Mismatched");
  });

  it.each(["https://www.sandbox.paypal.com.evil.test", "https://www.paypal.com", "http://www.sandbox.paypal.com", "/relative"])(
    "rejects unsafe or wrong-environment approval URLs %s", href => {
      expect(getApprovalUrl({ ...sub, links: [{ href, rel: "approve" }] })).toBeNull();
    },
  );

  it("posts merchant activation and explicit cancellation and surfaces provider failures", async () => {
    responses(token);
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    responses(token);
    fetchMock.mockResolvedValueOnce(new Response("confidential", { status: 422 }));
    await activatePayPalSubscription(sub.id);
    await expect(cancelPayPalSubscription(sub.id)).rejects.toThrow("PayPal request failed (422)");
    expect(fetchMock.mock.calls[1][0]).toBe(api + "/billing/subscriptions/I-TEST/activate");
    expect(fetchMock.mock.calls[3][0]).toBe(api + "/billing/subscriptions/I-TEST/cancel");
  });
});

describe("PayPal transaction history", () => {
  const from = new Date("2026-12-01T00:00:00.000Z");
  const to = new Date("2026-12-21T00:00:00.000Z");
  const sale = {
    id: "TXN1", status: "COMPLETED", time: "2026-12-09T01:23:45Z",
    amount_with_breakdown: { gross_amount: { value: "9.00", currency_code: "USD" } },
  };

  it("queries the specified period and returns only reconciliation fields", async () => {
    responses(token, { transactions: [{ ...sale, payer_email: "reader@example.test" }], total_items: 1, total_pages: 1 });
    expect(await getPayPalTransactions(sub.id, from, to)).toEqual([sale]);
    const url = new URL(String(fetchMock.mock.calls[1][0]));
    expect(url.origin + url.pathname).toBe(api + "/billing/subscriptions/I-TEST/transactions");
    expect(url.searchParams.get("start_time")).toBe(from.toISOString());
    expect(url.searchParams.get("end_time")).toBe(to.toISOString());
  });

  it.each([{ transactions: [] }, { total_items: 0, total_pages: 0 }])(
    "handles a zero result %j", async page => {
      responses(token, page);
      expect(await getPayPalTransactions(sub.id, from, to)).toEqual([]);
    },
  );

  it.each([
    {}, { transactions: null }, { transactions: [sale], total_items: 2 },
    { transactions: [sale], total_pages: 2 }, { transactions: [sale], links: [{ rel: "next" }] },
    { transactions: [sale, sale] }, { transactions: [null] },
    { transactions: [{ ...sale, amount_with_breakdown: {} }] },
    { transactions: [{ ...sale, time: "unknown" }] }, { transactions: [{ ...sale, status: "" }] },
  ])("rejects invalid or incomplete results %j", async page => {
    responses(token, page);
    await expect(getPayPalTransactions(sub.id, from, to)).rejects.toThrow("Invalid");
  });

  it("rejects an inverted range before any PayPal request", async () => {
    await expect(getPayPalTransactions(sub.id, to, from)).rejects.toThrow("period");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("PayPal webhook postback", () => {
  const headers = new Headers({
    "PayPal-Auth-Algo": "SHA256withRSA", "PayPal-Cert-Url": "https://api.sandbox.paypal.com/cert",
    "PayPal-Transmission-Id": "event-id", "PayPal-Transmission-Time": "timestamp",
    "PayPal-Transmission-Sig": "signature",
  });
  const raw = '{ "id" : "WH-1", "example":1.00 }';

  it("preserves the exact signed JSON and requires a verified response", async () => {
    responses(token, { verification_status: "SUCCESS" }, token, { verification_status: "FAILURE" });
    expect(await verifyPayPalWebhook(headers, raw)).toBe(true);
    const [url, init] = fetchMock.mock.calls[1];
    expect(url).toBe(api + "/notifications/verify-webhook-signature");
    expect(init?.body).toContain(raw);
    expect(JSON.parse(String(init?.body))).toMatchObject({
      webhook_id: "webhook-id", transmission_sig: "signature", webhook_event: { id: "WH-1" },
    });
    expect(await verifyPayPalWebhook(headers, raw)).toBe(false);
  });

  it("rejects missing signature headers and invalid events before making a network request", async () => {
    expect(await verifyPayPalWebhook(new Headers(), raw)).toBe(false);
    expect(await verifyPayPalWebhook(headers, "null")).toBe(false);
    expect(await verifyPayPalWebhook(headers, '{}, "webhook_id":"wrong"')).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
