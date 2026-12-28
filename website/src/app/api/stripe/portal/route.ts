import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { billingError, getBillingStripe, verifyStripeCustomer } from "@/lib/billing";
import { STRIPE_BILLING_STATUSES } from "@/lib/billing-state";

export async function POST() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  const admin = createAdminClient();
  const { data: profile, error: profileError } = await admin
    .from("profiles")
    .select("stripe_customer_id")
    .eq("id", user.id)
    .single();

  if (profileError) return billingError();
  if (!profile?.stripe_customer_id) {
    return NextResponse.json(
      { error: "No Stripe customer found" },
      { status: 400 }
    );
  }

  const stripe = getBillingStripe();
  if (!await verifyStripeCustomer(stripe, profile.stripe_customer_id, user.id)) {
    return billingError("Unable to verify billing profile");
  }

  const { data: subscriptions, error } = await admin
    .from("subscriptions")
    .select("stripe_subscription_id")
    .eq("user_id", user.id)
    .not("stripe_subscription_id", "is", null)
    .in("status", STRIPE_BILLING_STATUSES);
  if (error) return billingError();
  if (!subscriptions?.length) {
    return billingError("There’s no Stripe subscription to manage. Return to your account to continue checkout.", 409);
  }

  const session = await stripe.billingPortal.sessions.create({
    customer: profile.stripe_customer_id,
    return_url: `${process.env.NEXT_PUBLIC_SITE_URL}/account`,
  });

  return NextResponse.json({ url: session.url });
}
