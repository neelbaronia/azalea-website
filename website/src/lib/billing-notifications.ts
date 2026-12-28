import { createHash } from "node:crypto";
import type Stripe from "stripe";
import type { Admin } from "./billing";
import { scanFailures } from "./billing-failures";

const HOUR = 3600;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

type Kind = "reminder" | "abandoned" | "failed";

function membership(session: Stripe.Checkout.Session, price: string) {
  return session.livemode && session.mode === "subscription" &&
    session.metadata?.azalea_flow === "membership_v1" &&
    session.client_reference_id && UUID.test(session.client_reference_id) &&
    session.line_items?.data.length === 1 && !session.line_items.has_more &&
    session.line_items.data[0].price?.id === price && session.line_items.data[0].quantity === 1;
}

// Stripe is the source of session state. No delayed tasks run in the request that
// starts checkout. This also covers browser closes, stale tabs and missed webhooks.
export async function sendBillingNotifications(
  stripe: Stripe, admin: Admin, price: string, now = Math.floor(Date.now() / 1000),
) {
  const counts = { reminder: 0, abandoned: 0, failed: 0 };
  const since = now - 48 * HOUR;
  async function notify(
    kind: Kind, customer: string, user: string | null, key: string, timestamp: number, code: string | null,
  ) {
    if (user !== null && !UUID.test(user)) return;
    const { data, error } = await admin.rpc("notify_billing_event", {
      p_kind: kind, p_customer: customer, p_user: user,
      p_key: createHash("sha256").update(key).digest("hex"),
      p_occurred_at: new Date(timestamp * 1000).toISOString(), p_code: code,
    });
    if (error || !["queued", "skipped", "duplicate"].includes(data)) throw new Error("Mail queue failed");
    if (data === "queued") counts[kind]++;
  }

  // Check actual failed attempts first. Never infer a decline from an open session.
  const failed = await scanFailures(stripe, since, now, price, async failure => {
    await notify("failed", failure.customer, failure.userId ?? null, failure.key, failure.created, failure.code);
  });

  // Stripe lists newest first. A later checkout supersedes an abandoned or
  // manually expired one, even if that newer checkout is less than an hour old.
  const seen = new Set<string>();
  for await (const session of stripe.checkout.sessions.list({
    created: { gte: since }, limit: 100, expand: ["data.line_items"],
  })) {
    const customer = typeof session.customer === "string" ? session.customer : session.customer?.id;
    if (!customer || !membership(session, price) || failed.has(customer) || seen.has(customer)) continue;
    seen.add(customer);
    if (session.created > now - HOUR || session.payment_status !== "unpaid" || session.subscription) continue;
    const kind = session.status === "open" && session.expires_at > now ? "reminder"
      : session.status === "expired" && session.expires_at <= now ? "abandoned" : null;
    if (!kind) continue;

    // Check the provider again immediately before enqueue, including payments
    // whose subscription webhook has not yet reached the membership database.
    const subscriptions = await stripe.subscriptions.list({ customer, status: "all", limit: 100 });
    if (subscriptions.has_more || subscriptions.data.some(s =>
      !["incomplete_expired", "canceled"].includes(s.status) || s.created >= session.created
    )) continue;
    const latest = await stripe.checkout.sessions.retrieve(session.id);
    if (!latest.livemode || latest.status !== session.status || latest.payment_status !== "unpaid" ||
        latest.customer !== customer || latest.client_reference_id !== session.client_reference_id ||
        latest.subscription || latest.payment_intent) continue;
    await notify(kind, customer, session.client_reference_id, session.id, session.created, null);
  }
  return counts;
}
