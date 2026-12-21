import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { blocksCheckout } from "@/lib/billing-state";
import Stripe from "stripe";

export type Admin = ReturnType<typeof createAdminClient>;

export function getBillingStripe() {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key || (process.env.VERCEL_ENV === "production" && !key.startsWith("sk_live_") && !key.startsWith("rk_live_"))) {
    throw new Error("Missing Stripe configuration for this environment");
  }
  return new Stripe(key, { timeout: 10000, maxNetworkRetries: 1 });
}

export function billingError(message = "Unable to verify billing status. Please try again.", status = 503) {
  return NextResponse.json({ error: message }, { status });
}

// Serialize the final billing checks, including simultaneous provider switches.
export async function withBillingLock(admin: Admin, userId: string, work: () => Promise<Response>) {
  const token = randomUUID();
  const { data, error } = await admin.rpc("claim_billing_lock", { p_user_id: userId, p_token: token });
  if (error) return billingError();
  if (data !== true) return billingError("A payment update is in progress. Try again shortly.", 409);
  try {
    return await work();
  } finally {
    const { error } = await admin.from("billing_locks").delete().eq("user_id", userId).eq("token", token);
    if (error) console.error("Could not release billing lock");
  }
}

export async function existingBilling(admin: Admin, userId: string) {
  const { data, error } = await admin.from("subscriptions").select("*").eq("user_id", userId)
    .in("status", ["active", "trialing", "past_due", "unpaid", "paused", "incomplete"]);
  if (error) throw new Error("Could not check existing subscriptions");
  return (data ?? []).some(blocksCheckout);
}

export async function verifyStripeCustomer(stripe: Stripe, customerId: string, userId: string) {
  const customer = await stripe.customers.retrieve(customerId);
  return !customer.deleted && customer.metadata.supabase_user_id === userId;
}

// A tab left open before a PayPal confirmation must no longer be payable.
// Expire first, then recheck Stripe in case payment won that race.
export async function closeStripeCheckout(admin: Admin, userId: string) {
  const { data, error } = await admin.from("profiles").select("stripe_customer_id").eq("id", userId).single();
  if (error || !data) throw new Error("Missing billing profile");
  const customer = data.stripe_customer_id;
  if (!customer) return true;
  const stripe = getBillingStripe();
  if (!(await verifyStripeCustomer(stripe, customer, userId))) throw new Error("Unverified Stripe customer");
  const sessions = await stripe.checkout.sessions.list({ customer, status: "open", limit: 100 });
  if (sessions.has_more) throw new Error("Could not check all Stripe sessions");
  for (const session of sessions.data) {
    if (session.mode !== "subscription") continue;
    if (session.client_reference_id !== userId || session.customer !== customer) return false;
    await stripe.checkout.sessions.expire(session.id);
  }
  const subs = await stripe.subscriptions.list({ customer, status: "all", limit: 100 });
  return !subs.has_more && subs.data.every(sub => ["incomplete_expired", "canceled"].includes(sub.status));
}
