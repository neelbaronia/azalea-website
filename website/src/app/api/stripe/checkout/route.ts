import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getMembershipAccess } from "@/lib/membership-access";
import Stripe from "stripe";

function getStripe() {
  const secretKey = process.env.STRIPE_SECRET_KEY;

  if (!secretKey) {
    throw new Error("STRIPE_SECRET_KEY is not configured");
  }

  if (process.env.VERCEL_ENV === "production" && secretKey.startsWith("sk_test_")) {
    throw new Error("Production checkout cannot use a Stripe test key");
  }

  return new Stripe(secretKey);
}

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

  const admin = createAdminClient();
  const { data: existingSubscription, error: subscriptionError } = await admin
    .from("subscriptions")
    .select("id")
    .eq("user_id", user.id)
    .in("status", ["active", "trialing"])
    .limit(1)
    .maybeSingle();

  if (subscriptionError) {
    return NextResponse.json({ error: "Unable to verify billing status" }, { status: 503 });
  }
  if (existingSubscription) {
    return NextResponse.json({ url: "/account" });
  }

  const stripe = getStripe();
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
    const customer = await stripe.customers.retrieve(customerId);
    if (customer.deleted || customer.metadata.supabase_user_id !== user.id) {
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

  const open = sessions.data.find(s =>
    s.status === "open" && s.mode === "subscription" && s.url &&
    s.customer === customerId && s.client_reference_id === user.id &&
    s.livemode === price.livemode && s.expires_at > Date.now() / 1000 &&
    s.line_items?.data.length === 1 && !s.line_items.has_more &&
    s.line_items.data[0].price?.id === priceId && s.line_items.data[0].quantity === 1
  );
  if (open) return NextResponse.json({ url: open.url });

  const session = await stripe.checkout.sessions.create({
    customer: customerId,
    client_reference_id: user.id,
    payment_method_types: ["card"],
    line_items: [{ price: priceId, quantity: 1 }],
    mode: "subscription",
    subscription_data: {
      metadata: { supabase_user_id: user.id },
    },
    success_url: `${process.env.NEXT_PUBLIC_SITE_URL}/account?success=true`,
    cancel_url: `${process.env.NEXT_PUBLIC_SITE_URL}/subscribe?canceled=true`,
  }, {
    idempotencyKey: idempotencyKey("azalea-checkout", customerId, priceId, sessions.data[0]?.id ?? "first"),
  });

  return NextResponse.json({ url: session.url });
}
