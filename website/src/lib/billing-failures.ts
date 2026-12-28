import type Stripe from "stripe";

type Failure = { customer: string; userId?: string; key: string; code: string; created: number };

function id(value: string | { id: string } | null | undefined) {
  return typeof value === "string" ? value : value?.id;
}

async function membershipInvoice(stripe: Stripe, invoice: Stripe.Invoice, priceId: string) {
  // Events retain the API version they were created with, including pre-Basil invoices.
  const legacy = invoice as Stripe.Invoice & { subscription?: string };
  if (!invoice.attempted || invoice.amount_due <= 0 ||
      !(invoice.parent?.subscription_details?.subscription || legacy.subscription)) return false;
  const matches = (line: Stripe.InvoiceLineItem & { price?: Stripe.Price }) =>
    id(line.pricing?.price_details?.price ?? line.price) === priceId;
  if (invoice.lines.data.some(matches)) return true;
  if (invoice.lines.has_more) {
    for await (const line of stripe.invoices.listLineItems(invoice.id, { limit: 100 })) {
      if (matches(line)) return true;
    }
  }
  return false;
}

// Subscription Checkout can fail before Stripe creates a subscription or invoice.
// It doesn't expose payment_intent on the session in subscription mode.
async function initialCheckout(
  stripe: Stripe, intent: Stripe.PaymentIntent, customer: string, created: number, priceId: string,
) {
  // An invoice's own event is authoritative, including retries on the same intent.
  if ((intent as Stripe.PaymentIntent & { invoice?: string }).invoice) return null;
  const invoices = await stripe.invoicePayments.list({
    payment: { type: "payment_intent", payment_intent: intent.id }, limit: 1,
  });
  if (invoices.data.length) return null;

  let matched: string | null = null;
  for await (const session of stripe.checkout.sessions.list({
    customer, created: { gte: created - 86400, lte: created }, limit: 100, expand: ["data.line_items"],
  })) {
    if (!session.livemode || id(session.customer) !== customer) continue;
    if (session.mode !== "subscription" && id(session.payment_intent) === intent.id) return null;
    if (session.mode === "subscription" && session.client_reference_id &&
        session.created <= intent.created && intent.created <= created && session.expires_at >= created &&
        session.amount_total === intent.amount && session.currency === intent.currency &&
        session.line_items?.data.some(line => line.price?.id === priceId)) {
      if (matched && matched !== session.client_reference_id) return null;
      matched = session.client_reference_id;
    }
  }
  return matched;
}

// Poll overlapping windows. Use the Stripe event ID for durable deduplication in
// the caller. Don't swallow a partial Stripe read and misclassify a failed checkout.
export async function scanFailures(
  stripe: Stripe, since: number, until: number, priceId: string, notify: (failure: Failure) => Promise<void>,
): Promise<Set<string>> {
  const customers = new Set<string>();
  const seen = new Set<string>();
  for await (const event of stripe.events.list({
    created: { gte: since, lte: until },
    types: ["invoice.payment_failed", "payment_intent.payment_failed"], limit: 100,
  })) {
    if (!event.livemode || seen.has(event.id)) continue;
    seen.add(event.id);
    if (event.type !== "invoice.payment_failed" && event.type !== "payment_intent.payment_failed") continue;
    const customer = id(event.data.object.customer);
    if (!customer || !event.data.object.livemode) continue;

    let userId: string | undefined;
    let code = "invoice_payment_failed";
    if (event.type === "invoice.payment_failed") {
      const invoice = event.data.object;
      if (!await membershipInvoice(stripe, invoice, priceId)) continue;
      userId = invoice.parent?.subscription_details?.metadata?.supabase_user_id;
    } else {
      const intent = event.data.object;
      userId = await initialCheckout(stripe, intent, customer, event.created, priceId) ?? undefined;
      if (!userId) continue;
      const reason = intent.last_payment_error?.decline_code ?? intent.last_payment_error?.code;
      code = reason && /^[a-z0-9_]{1,80}$/.test(reason) ? reason : "payment_intent_failed";
    }
    customers.add(customer);
    await notify({ customer, userId, key: event.id, created: event.created, code });
  }
  return customers;
}
