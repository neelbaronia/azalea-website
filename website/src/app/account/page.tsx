import { redirect } from "next/navigation";
import Image from "next/image";
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getMembershipAccess, type MembershipAccess } from "@/lib/membership-access";
import { AUDIO_APP_ICON } from "@/lib/audio-branding";
import AccountActions from "./account-actions";
import { blocksCheckout, STRIPE_BILLING_STATUSES } from "@/lib/billing-state";
import { getBillingStripe } from "@/lib/billing";
import { paypalEnabled } from "@/lib/paypal";

const IOS_APP_URL = "https://apps.apple.com/us/app/azalea-audio/id6761150322";

type SubscriptionRow = {
  id?: string;
  user_id: string;
  stripe_subscription_id: string | null;
  paypal_subscription_id: string | null;
  paypal_status: string | null;
  stripe_price_id: string | null;
  status: string;
  current_period_start: string | null;
  current_period_end: string | null;
  cancel_at_period_end: boolean;
  created_at?: string;
};

async function syncLatestStripeSubscription({
  userId,
  customerId,
}: {
  userId: string;
  customerId: string;
}) {
  const stripe = getBillingStripe();
  const admin = createAdminClient();
  const subscriptions = await stripe.subscriptions.list({
    customer: customerId,
    status: "all",
    limit: 10,
  });

  // Only reconcile subscriptions created for this authenticated account.
  const owned = subscriptions.data.filter(item => item.metadata.supabase_user_id === userId);
  const subscription =
    owned.find((item) => item.status === "active" || item.status === "trialing") ??
    owned[0];

  if (!subscription) return null;

  const item = subscription.items.data[0];
  const subscriptionData = {
    user_id: userId,
    stripe_subscription_id: subscription.id,
    stripe_price_id: item?.price.id ?? null,
    status: subscription.status === "incomplete_expired" ? "canceled" : subscription.status,
    current_period_start: item
      ? new Date(item.current_period_start * 1000).toISOString()
      : null,
    current_period_end: item
      ? new Date(item.current_period_end * 1000).toISOString()
      : null,
    cancel_at_period_end: subscription.cancel_at_period_end,
  };

  const { data, error } = await admin
    .from("subscriptions")
    .upsert(subscriptionData, { onConflict: "stripe_subscription_id" })
    .select("*")
    .single();

  if (error) {
    console.error("Error syncing Stripe subscription:", error);
    return null;
  }

  if (subscription.status === "active" || subscription.status === "trialing") {
    const { data: authUser } = await admin.auth.admin.getUserById(userId);
    await admin.auth.admin.updateUserById(userId, {
      user_metadata: {
        ...(authUser.user?.user_metadata ?? {}),
        pending_payment: false,
      },
    });
  }

  return data as SubscriptionRow;
}

function isCurrent(row: SubscriptionRow) {
  return ["active", "trialing"].includes(row.status) &&
    (!row.current_period_end || Date.parse(row.current_period_end) > Date.now());
}

export default async function AccountPage({
  searchParams,
}: {
  searchParams?: Promise<{ success?: string; paypal?: string }>;
}) {
  const params = await searchParams;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("full_name, stripe_customer_id")
    .eq("id", user.id)
    .single();

  const { data, error: subscriptionError } = await supabase
    .from("subscriptions")
    .select("*")
    .eq("user_id", user.id)
    .order("created_at", { ascending: false });

  // An abandoned checkout may be newer than a paid or retrying membership.
  const rows: SubscriptionRow[] = data ?? [];
  let subscription = rows.find(isCurrent) ?? rows.find(blocksCheckout) ?? rows[0];

  if (
    params?.success === "true" && profile?.stripe_customer_id &&
    !rows.some(isCurrent)
  ) {
    try {
      const refreshed = await syncLatestStripeSubscription({
        userId: user.id,
        customerId: profile.stripe_customer_id,
      });
      if (refreshed && (isCurrent(refreshed) || !subscription || !blocksCheckout(subscription))) {
        subscription = refreshed;
      }
    } catch {
      console.error("Unable to refresh Stripe membership");
    }
  }

  let membership: MembershipAccess | null = null;
  try {
    membership = await getMembershipAccess(supabase);
  } catch (error) {
    console.error("Error verifying membership access:", error);
  }
  const hasAccess = membership?.has_access ?? null;
  const isActive = subscription && isCurrent(subscription);
  const paypalId = subscription?.paypal_subscription_id;
  const state = subscription?.paypal_status;
  const stopped = state === "CANCELLED" || state === "EXPIRED";
  const processing = !!paypalId && !stopped && (
    state === "ACTIVATING" ||
    (state === "ACTIVE" && subscription.status === "incomplete") ||
    params?.paypal === "processing"
  );
  const configured = !!paypalId && paypalEnabled();
  const canSubscribe = hasAccess === false && !subscriptionError && !processing &&
    !(subscription && blocksCheckout(subscription));
  const hasStripeBilling = !subscriptionError && !!profile?.stripe_customer_id &&
    !!subscription?.stripe_subscription_id && !paypalId && STRIPE_BILLING_STATUSES.includes(subscription.status);
  const approved = configured && state === "APPROVED";
  const label = processing && !isActive ? "Confirming payment"
    : stopped ? (isActive ? "Renewal canceled" : "Ended")
    : state === "APPROVED" ? "Awaiting confirmation"
    : state === "APPROVAL_PENDING" ? "Awaiting approval"
    : state === "SUSPENDED" ? "Suspended"
    : paypalId && !isActive && subscription.status === "active" ? "Payment needs attention"
    : subscription?.status.replace("_", " ").replace(/^./, c => c.toUpperCase());

  return (
    <div className="min-h-screen flex items-center justify-center bg-[#fbfbfb] px-4">
      <div className="w-full max-w-sm">
        <Link
          href="/"
          className="mx-auto mb-10 flex w-fit items-center gap-2 transition-opacity hover:opacity-75"
          aria-label="Back to Azalea Labs"
        >
          <Image
            src={AUDIO_APP_ICON}
            alt=""
            width={40}
            height={40}
            className="h-10 w-10 rounded-xl shadow-[0_12px_28px_rgba(39,33,66,0.14)]"
            priority
          />
          <span className="flex flex-col leading-tight">
            <span className="font-[family-name:var(--font-geist-sans)] text-sm font-extrabold uppercase tracking-[0.18em] text-black">
              Azalea
            </span>
            <span className="font-[family-name:var(--font-geist-sans)] text-sm font-extrabold uppercase tracking-[0.18em] text-black">
              Labs
            </span>
          </span>
        </Link>
        {!hasAccess && (
          <h1 className="text-3xl font-bold text-center mb-8 font-[family-name:var(--font-geist-sans)]">
            Account
          </h1>
        )}

        {hasAccess && (
          <div>
            <a
              href={IOS_APP_URL}
              target="_blank"
              rel="noreferrer"
              aria-label="Download on the App Store"
              className="flex h-[56px] w-full items-center justify-center gap-3 rounded-xl bg-[#1f6b4e] px-5 text-white shadow-[0_16px_42px_rgba(31,107,78,0.22)] transition-colors hover:bg-[#184f3a]"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                className="h-6 w-6 shrink-0 fill-current"
              >
                <path d="M16.7 12.6c0-2 1.6-3 1.7-3.1-1-1.4-2.6-1.6-3.1-1.6-1.3-.1-2.6.8-3.2.8-.7 0-1.7-.8-2.8-.8-1.4 0-2.8.8-3.5 2.1-1.5 2.6-.4 6.4 1.1 8.5.7 1 1.6 2.1 2.8 2.1 1.1 0 1.5-.7 2.9-.7 1.3 0 1.7.7 2.9.7 1.2 0 2-1.1 2.7-2.1.8-1.2 1.1-2.3 1.1-2.3-.1 0-2.6-1-2.6-3.6ZM14.5 6.5c.6-.8 1.1-1.9 1-3-.9 0-2 .6-2.6 1.3-.6.7-1.1 1.8-1 2.9 1 .1 2-.5 2.6-1.2Z" />
              </svg>
              <span className="font-[family-name:var(--font-geist-sans)] text-sm font-semibold">
                Download on iOS
              </span>
            </a>
          </div>
        )}
        <div className="mt-6 bg-white rounded-2xl border border-gray-200 p-6 space-y-4">
          <div>
            <p className="text-xs uppercase tracking-wider text-gray-400 font-[family-name:var(--font-geist-sans)]">
              Name
            </p>
            <p className="text-sm font-medium font-[family-name:var(--font-geist-sans)]">
              {profile?.full_name || "—"}
            </p>
          </div>

          <div>
            <p className="text-xs uppercase tracking-wider text-gray-400 font-[family-name:var(--font-geist-sans)]">
              Email
            </p>
            <p className="text-sm font-medium font-[family-name:var(--font-geist-sans)]">
              {user.email}
            </p>
          </div>

          <div>
            <p className="text-xs uppercase tracking-wider text-gray-400 font-[family-name:var(--font-geist-sans)]">
              Membership access
            </p>
            <p className="text-sm font-medium font-[family-name:var(--font-geist-sans)]">
              {membership?.source === "grandfathered"
                ? "Grandfathered access"
                : hasAccess
                  ? "Included with your subscription"
                  : hasAccess === false
                    ? "No active membership"
                    : "Membership status temporarily unavailable"}
            </p>
            {membership?.source === "grandfathered" && (
              <p className="mt-1 text-xs text-gray-500 font-[family-name:var(--font-geist-sans)]">
                Your existing account has access without a paid subscription.
                {membership.expires_at
                  ? ` Access ends ${new Date(membership.expires_at).toLocaleDateString()}.`
                  : " This access does not expire."}
              </p>
            )}
            {hasAccess === null && (
              <p className="mt-1 text-xs text-gray-500 font-[family-name:var(--font-geist-sans)]">
                Please refresh to check your access before starting a subscription.
              </p>
            )}
          </div>

          <div>
            <p className="text-xs uppercase tracking-wider text-gray-400 font-[family-name:var(--font-geist-sans)]">
              Billing
            </p>
            {subscriptionError ? (
              <p className="text-sm text-gray-500">Billing status temporarily unavailable</p>
            ) : subscription ? (
              <div className="space-y-1">
                <p className="text-sm font-medium font-[family-name:var(--font-geist-sans)]">
                  <span className={`inline-block w-2 h-2 rounded-full mr-2 ${isActive ? "bg-green-500" : "bg-red-400"}`} />
                  {label} · {paypalId ? "PayPal" : "Stripe"}
                  {!stopped && subscription.cancel_at_period_end && " (cancels at period end)"}
                </p>
                {subscription.current_period_end && (
                  <p className="text-xs text-gray-600">
                    {isActive ? (paypalId ? "Paid through " : "Current billing period ends ") : "Billing period ended "}
                    {new Date(subscription.current_period_end).toLocaleDateString()}
                  </p>
                )}
                {processing && (
                  <p role="status" className="text-sm text-gray-600">
                    {isActive ? "Your PayPal billing change is pending." : "We’re checking your PayPal payment."}{" "}
                    Refresh the status before trying again.
                  </p>
                )}
              </div>
            ) : (
              <p className="text-sm text-gray-500 font-[family-name:var(--font-geist-sans)]">
                No paid subscription
              </p>
            )}
          </div>
        </div>

        <AccountActions
          hasStripeBilling={hasStripeBilling}
          canSubscribe={canSubscribe}
          pendingPayment={user.user_metadata?.pending_payment === true}
          checkoutReminder={user.user_metadata?.checkout_reminder === true}
          paypal={paypalId ? {
            id: paypalId,
            approved,
            canCancel: configured && params?.paypal !== "processing" && (state === "ACTIVE" || state === "SUSPENDED"),
            canRefresh: configured && !stopped,
            manage: state === "ACTIVE" || state === "SUSPENDED" || state === "ACTIVATING",
            sandbox: process.env.PAYPAL_MODE === "sandbox" && process.env.VERCEL_ENV !== "production",
          } : undefined}
        />
      </div>
    </div>
  );
}
