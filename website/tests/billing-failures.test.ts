import type Stripe from "stripe";
import { describe, expect, it, vi } from "vitest";
import { scanFailures } from "@/lib/billing-failures";

const customer = "cus_reader";
const price = "price_azalea";
const checkout = {
  customer, amount_total: 900, currency: "usd", created: 900, expires_at: 2000,
  livemode: true, mode: "subscription", client_reference_id: "reader",
  line_items: { data: [{ price: { id: price } }] },
};
const intent = {
  id: "pi_failed", customer, livemode: true, created: 1000, amount: 900, currency: "usd",
  last_payment_error: { code: "card_declined", decline_code: "insufficient_funds", message: "private" },
};
const invoice = {
  id: "in_renewal", customer: { id: customer }, livemode: true, amount_due: 900, attempted: true,
  parent: { subscription_details: { subscription: "sub_azalea", metadata: { supabase_user_id: "reader" } } },
  lines: { data: [{ pricing: { price_details: { price } } }], has_more: false },
};
const failure = (object: object, type = "payment_intent.payment_failed", id = "evt_failure") => ({
  id, type, livemode: true, created: 1100, data: { object },
});

function fixture(events: object[], sessions: object[] = [checkout]) {
  const list = vi.fn(async function* () { yield* events; });
  const links = vi.fn().mockResolvedValue({ data: [] });
  const lines = vi.fn();
  const stripe = {
    events: { list }, invoicePayments: { list: links }, invoices: { listLineItems: lines },
    checkout: { sessions: { list: () => sessions } },
  } as unknown as Stripe;
  const notify = vi.fn().mockResolvedValue(undefined);
  return { run: () => scanFailures(stripe, 800, 1200, price, notify), list, links, lines, notify };
}

describe("Azalea billing failure notifications", () => {
  it("identifies a real failed initial payment, with a stable key and no cardholder details", async () => {
    const event = failure(intent);
    const f = fixture([event, event]);
    expect(await f.run()).toEqual(new Set([customer]));
    expect(f.list).toHaveBeenCalledWith({
      created: { gte: 800, lte: 1200 }, types: ["invoice.payment_failed", "payment_intent.payment_failed"], limit: 100,
    });
    expect(f.notify).toHaveBeenCalledTimes(1);
    expect(f.notify).toHaveBeenCalledWith({
      customer, userId: "reader", key: "evt_failure", created: 1100, code: "insufficient_funds",
    });
    expect(f.links).toHaveBeenCalledWith({
      payment: { type: "payment_intent", payment_intent: "pi_failed" }, limit: 1,
    });
  });

  it("emits only the subscription invoice event when both Stripe objects fail", async () => {
    const f = fixture([failure(intent), failure(invoice, "invoice.payment_failed", "evt_invoice")]);
    f.links.mockResolvedValue({ data: [{ invoice: "in_renewal" }] });
    expect(await f.run()).toEqual(new Set([customer]));
    expect(f.notify.mock.calls).toEqual([[{
      customer, userId: "reader", key: "evt_invoice", created: 1100, code: "invoice_payment_failed",
    }]]);
  });

  it("uses later invoice pages and keeps genuine retry events distinct", async () => {
    const firstPage = { ...invoice, lines: { data: [], has_more: true } };
    const f = fixture(["evt_1", "evt_2"].map(key => failure(firstPage, "invoice.payment_failed", key)));
    f.lines.mockReturnValue(invoice.lines.data);
    await f.run();
    expect(f.notify.mock.calls.map(([v]) => v.key)).toEqual(["evt_1", "evt_2"]);
  });

  it("skips tests, expirations, unpaid checkouts, missing customers and unrelated invoices", async () => {
    const f = fixture([
      { ...failure(intent), livemode: false },
      failure({ ...intent, livemode: false }, undefined, "evt_test"),
      failure({ ...intent, customer: null }, undefined, "evt_unknown"),
      failure(checkout, "checkout.session.expired", "evt_expired"),
      failure({ ...invoice, attempted: false }, "invoice.payment_failed", "evt_unattempted"),
      failure({ ...invoice, parent: null }, "invoice.payment_failed", "evt_no_subscription"),
      failure({ ...invoice, lines: { data: [{ price: { id: "another" } }] } }, "invoice.payment_failed", "evt_other"),
    ]);
    expect(await f.run()).toEqual(new Set());
    expect(f.notify).not.toHaveBeenCalled();
    expect(f.links).not.toHaveBeenCalled();
  });

  it.each([
    { amount_total: 100 }, { currency: "gbp" }, { mode: "payment" }, { line_items: { data: [] } },
    { customer: "cus_another" }, { created: 1050 }, { expires_at: 1099 }, { client_reference_id: null },
  ])("excludes unrelated charges without a matching checkout %j", async patch => {
    expect(await fixture([failure(intent)], [{ ...checkout, ...patch }]).run()).toEqual(new Set());
  });

  it("rejects a same-value one-time payment even with an open membership checkout", async () => {
    const f = fixture([failure(intent)], [checkout, { ...checkout, mode: "payment", payment_intent: intent.id }]);
    expect(await f.run()).toEqual(new Set());
  });

  it("never forwards Stripe's free-text errors to notifications", async () => {
    const f = fixture([failure({ ...intent, last_payment_error: { decline_code: "private details" } })]);
    await f.run();
    expect(f.notify.mock.calls[0][0].code).toEqual("payment_intent_failed");
  });

  it("propagates read failures so the caller won't treat a failure as abandonment", async () => {
    const f = fixture([failure(intent)]);
    f.links.mockRejectedValue(new Error("temporarily unavailable"));
    await expect(f.run()).rejects.toThrow("temporarily unavailable");
    expect(f.notify).not.toHaveBeenCalled();
  });
});
