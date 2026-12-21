import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import Stripe from "stripe";

function getStripe() {
  return new Stripe(process.env.STRIPE_SECRET_KEY!);
}

export async function POST(req: NextRequest) {
  const stripe = getStripe();
  const body = await req.text();
  const signature = req.headers.get("stripe-signature");

  if (!signature) {
    return NextResponse.json({ error: "Missing signature" }, { status: 400 });
  }

  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(
      body,
      signature,
      process.env.STRIPE_WEBHOOK_SECRET!
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error("Webhook signature verification failed:", message);
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  }

  if (process.env.VERCEL_ENV === "production" && !event.livemode) {
    return NextResponse.json({ error: "Test event" }, { status: 400 });
  }
  // A delayed delivery must not reinstate a subscription that's since ended.
  // Ignore expired checkouts. A database failure must cause Stripe to retry.
  try {
    switch (event.type) {
      case "checkout.session.completed": {
        const session = event.data.object;
        if (session.mode === "subscription" && session.subscription) {
          const id = typeof session.subscription === "string" ? session.subscription : session.subscription.id;
          await upsertSubscription(await stripe.subscriptions.retrieve(id));
        }
        break;
      }
      case "customer.subscription.created":
      case "customer.subscription.updated":
        await upsertSubscription(await stripe.subscriptions.retrieve(event.data.object.id));
        break;
      case "customer.subscription.deleted":
        await upsertSubscription(event.data.object);
        break;
    }
  } catch {
    console.error("Stripe subscription reconciliation failed", event.type);
    return NextResponse.json({ error: "Unable to sync subscription" }, { status: 503 });
  }

  return NextResponse.json({ received: true });
}

async function upsertSubscription(subscription: Stripe.Subscription) {
  const admin = createAdminClient();
  // Find the user by stripe_customer_id
  const customerId =
    typeof subscription.customer === "string"
      ? subscription.customer
      : subscription.customer.id;

  const { data: profile, error: profileError } = await admin
    .from("profiles")
    .select("id")
    .eq("stripe_customer_id", customerId)
    .maybeSingle();
  if (profileError) throw profileError;

  if (!profile) {
    console.error("No profile found for Stripe customer:", customerId);
    return;
  }

  if (subscription.metadata?.supabase_user_id && subscription.metadata.supabase_user_id !== profile.id) {
    throw new Error("Mismatched billing profile");
  }
  const item = subscription.items.data[0];
  const subscriptionData = {
    user_id: profile.id,
    stripe_subscription_id: subscription.id,
    stripe_price_id: item?.price.id ?? null,
    // Our subscription_status enum uses canceled for this terminal state.
    status: subscription.status === "incomplete_expired" ? "canceled" : subscription.status,
    current_period_start: item
      ? new Date(item.current_period_start * 1000).toISOString()
      : null,
    current_period_end: item
      ? new Date(item.current_period_end * 1000).toISOString()
      : null,
    cancel_at_period_end: subscription.cancel_at_period_end,
  };

  const { error } = await admin
    .from("subscriptions")
    .upsert(subscriptionData, { onConflict: "stripe_subscription_id" });

  if (error) throw error;

  if (subscription.status === "active" || subscription.status === "trialing") {
    const { data: authUser } = await admin.auth.admin.getUserById(profile.id);
    await admin.auth.admin.updateUserById(profile.id, {
      user_metadata: {
        ...(authUser.user?.user_metadata ?? {}),
        pending_payment: false,
      },
    });
  }
}
