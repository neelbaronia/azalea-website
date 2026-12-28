import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getMembershipAccess } from "@/lib/membership-access";
import { billingError, existingBilling, getBillingStripe, verifyStripeCustomer, withBillingLock, type Admin } from "@/lib/billing";
import { paypalEnabled } from "@/lib/paypal";

// A retry racing another request should not create a second customer or session.
function idempotencyKey(...parts: string[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export async function POST() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  try {
    if (paypalEnabled()) {
      const admin = createAdminClient();
      return await withBillingLock(admin, user.id, () => checkout(supabase, user, admin));
    }
    return await checkout(supabase, user);
  } catch {
    return billingError("Unable to start checkout. Please try again.");
  }
}

async function checkout(
  supabase: Awaited<ReturnType<typeof createClient>>,
  user: { id: string; email?: string },
  lockedAdmin?: Admin,
) {
  try {
    if ((await getMembershipAccess(supabase)).has_access) {
      return NextResponse.json({ url: "/account" });
    }
  } catch (error) {
    console.error("Error verifying membership before checkout:", error);
    return NextResponse.json(
      { error: "Unable to verify membership access. Please try again." },
      { status: 503 },
    );
  }

  const admin = lockedAdmin ?? createAdminClient();
  if (lockedAdmin) {
    if (await existingBilling(admin, user.id)) return NextResponse.json({ url: "/account" });
  } else {
    const { data, error } = await admin.from("subscriptions").select("id").eq("user_id", user.id)
      .in("status", ["active", "trialing", "past_due", "unpaid", "paused"]).limit(1).maybeSingle();
    if (error) return billingError();
    if (data) return NextResponse.json({ url: "/account" });
  }

  const stripe = getBillingStripe();
  const priceId = process.env.STRIPE_PRICE_ID;
  if (!priceId) {
    throw new Error("STRIPE_PRICE_ID is not configured");
  }

  const price = await stripe.prices.retrieve(priceId);
  if (!price.active || price.type !== "recurring") {
    throw new Error("STRIPE_PRICE_ID must reference an active recurring price");
  }
  if (process.env.VERCEL_ENV === "production" && !price.livemode) {
    throw new Error("Production checkout cannot use a Stripe test price");
  }

  const { data: profile, error: profileError } = await admin
    .from("profiles")
    .select("stripe_customer_id")
    .eq("id", user.id)
    .single();

  if (profileError || !profile) {
    return NextResponse.json({ error: "Unable to verify billing profile" }, { status: 503 });
  }

  let customerId: string | null = profile.stripe_customer_id;

  if (!customerId) {
    const customer = await stripe.customers.create({
      email: user.email,
      metadata: { supabase_user_id: user.id },
    }, { idempotencyKey: idempotencyKey("azalea-customer", user.id) });
    customerId = customer.id;

    const { error: updateError } = await admin
      .from("profiles")
      .update({ stripe_customer_id: customerId })
      .eq("id", user.id);
    if (updateError) {
      return NextResponse.json({ error: "Unable to save billing profile" }, { status: 503 });
    }
  } else {
    if (!await verifyStripeCustomer(stripe, customerId, user.id)) {
      return NextResponse.json({ error: "Unable to verify billing profile" }, { status: 503 });
    }
  }

  // Include expired sessions so an expired link gets a new idempotency key.
  const [sessions, subscriptions] = await Promise.all([
    stripe.checkout.sessions.list({
      customer: customerId,
      limit: 10,
      expand: ["data.line_items"],
    }),
    stripe.subscriptions.list({ customer: customerId, status: "all", limit: 100 }),
  ]);

  // The payment may have succeeded before the subscription webhook arrived.
  if (subscriptions.data.some(s => s.status === "active" || s.status === "trialing")) {
    return NextResponse.json({ url: "/account?success=true" });
  }

  if (subscriptions.has_more || subscriptions.data.some(s =>
    ["unpaid", "paused", "past_due"].includes(s.status)
  )) return NextResponse.json({ url: "/account" });

  const open = sessions.data.find(s =>
    s.status === "open" && s.mode === "subscription" && s.url &&
    s.customer === customerId && s.client_reference_id === user.id &&
    s.livemode === price.livemode && s.expires_at > Date.now() / 1000 &&
    s.line_items?.data.length === 1 && !s.line_items.has_more &&
    s.line_items.data[0].price?.id === priceId && s.line_items.data[0].quantity === 1
  );
  if (open?.payment_method_types.includes("link")) return NextResponse.json({ url: open.url });
  // Retire any pre-Link session before replacing it. If it completed mid-request,
  // expiry fails and the retry will reconcile the subscription.
  if (open) await stripe.checkout.sessions.expire(open.id);

  const session = await stripe.checkout.sessions.create({
    customer: customerId,
    client_reference_id: user.id,
    metadata: { azalea_flow: "membership_v1" },
    // Stripe Checkout presents Apple Pay and Google Pay as card wallets
    // on eligible devices. Link is an explicit method for recurring billing.
    payment_method_types: ["card", "link"],
    line_items: [{ price: priceId, quantity: 1 }],
    mode: "subscription",
    subscription_data: {
      metadata: { supabase_user_id: user.id },
    },
    success_url: `${process.env.NEXT_PUBLIC_SITE_URL}/account?success=true`,
    cancel_url: `${process.env.NEXT_PUBLIC_SITE_URL}/subscribe?canceled=true`,
  }, {
    idempotencyKey: idempotencyKey("azalea-checkout-membership-v1", customerId, priceId, open?.id ?? sessions.data[0]?.id ?? "first"),
  });

  return NextResponse.json({ url: session.url });
}
