"use client";

import { useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { useRouter } from "next/navigation";
import Link from "next/link";
import CheckoutReminder from "@/components/CheckoutReminder";

type BillingAction = "stripe/portal" | "paypal/cancel" | "paypal/refresh";

type PayPalActions = {
  id: string;
  approved: boolean;
  canCancel: boolean;
  canRefresh: boolean;
  manage: boolean;
  sandbox: boolean;
};

const button = "flex min-h-12 w-full items-center justify-center rounded-xl px-5 py-3 text-sm font-semibold transition-colors disabled:opacity-50";
const manage = button + " bg-black text-white hover:bg-gray-800";
const secondary = button + " border border-gray-200 bg-white hover:bg-gray-50";

export default function AccountActions({
  hasStripeBilling,
  canSubscribe,
  pendingPayment,
  checkoutReminder,
  paypal,
}: {
  hasStripeBilling: boolean;
  canSubscribe: boolean;
  pendingPayment: boolean;
  checkoutReminder: boolean;
  paypal?: PayPalActions;
}) {
  const [busy, setBusy] = useState<BillingAction | null>(null);
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [reminder, setReminder] = useState(checkoutReminder);
  const [savingReminder, setSavingReminder] = useState(false);
  const router = useRouter();
  const supabase = createClient();

  async function updateBilling(action: BillingAction) {
    if (busy) return;
    setBusy(action);
    setError("");
    const portal = action === "stripe/portal";
    try {
      const res = await fetch("/api/" + action, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(portal ? {} : { subscriptionId: paypal?.id }),
        signal: AbortSignal.timeout(45000),
      });
      const data = await res.json();
      if (!res.ok || !data.url) {
        setError(data.error || "We couldn’t update billing. Please try again.");
      } else if (portal && new URL(data.url).origin === "https://billing.stripe.com") {
        location.assign(data.url);
      } else if (!portal && ["/account", "/account?paypal=processing"].includes(data.url)) {
        setConfirming(false);
        location.replace(data.url);
      } else {
        throw new Error("Invalid billing destination");
      }
    } catch {
      setError("We couldn’t verify your billing status. Refresh the page and try again.");
    } finally {
      setBusy(null);
    }
  }

  async function saveReminder(checked: boolean) {
    setError("");
    setSavingReminder(true);
    setReminder(checked);
    try {
      const { error } = await supabase.auth.updateUser({ data: { checkout_reminder: checked } });
      if (error) throw error;
    } catch {
      setReminder(!checked);
      setError("We couldn’t save your reminder preference. Please try again.");
    } finally {
      setSavingReminder(false);
    }
  }

  async function handleSignOut() {
    await supabase.auth.signOut();
    router.push("/");
  }

  return (
    <div className="mt-6 space-y-3 font-[family-name:var(--font-geist-sans)]">
      {error && <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      {canSubscribe && !paypal && (
        <CheckoutReminder checked={reminder} disabled={savingReminder} onChange={saveReminder} />
      )}
      {savingReminder && (
        <button className={button + " bg-[#1f6b4e] text-white"} disabled>Saving preference…</button>
      )}
      {canSubscribe && !savingReminder && (
        <Link
          href={paypal?.approved ? "/subscribe?paypal=confirm&subscription_id=" + encodeURIComponent(paypal.id) : "/subscribe"}
          className={button + " bg-[#1f6b4e] text-white hover:bg-[#184f3a]"}
        >
          {paypal?.approved ? "Confirm PayPal subscription" : pendingPayment ? "Resume checkout" : "Subscribe Now"}
        </Link>
      )}

      {hasStripeBilling && (
        <button onClick={() => updateBilling("stripe/portal")} disabled={!!busy} className={manage}>
          {busy ? "Loading…" : "Manage Billing"}
        </button>
      )}

      {paypal?.manage && (
        <a
          className={manage}
          href={paypal.sandbox ? "https://www.sandbox.paypal.com/myaccount/autopay/" : "https://www.paypal.com/myaccount/autopay/"}
          target="_blank"
          rel="noreferrer"
        >
          Manage billing on PayPal
        </a>
      )}

      {paypal?.canRefresh && (
        <button onClick={() => updateBilling("paypal/refresh")} disabled={!!busy} className={secondary}>
          {busy === "paypal/refresh" ? "Checking…" : "Refresh PayPal status"}
        </button>
      )}

      {paypal?.canCancel && (confirming ? (
        <div className="space-y-3 rounded-xl border border-gray-200 bg-white p-4 text-sm">
          <p>Stop automatic renewals through PayPal? You’ll keep access through any remaining paid time.</p>
          <button disabled={!!busy} onClick={() => setConfirming(false)} className={secondary}>Keep membership</button>
          <button disabled={!!busy} onClick={() => updateBilling("paypal/cancel")} className={button + " bg-red-700 text-white hover:bg-red-800"}>
            {busy === "paypal/cancel" ? "Canceling…" : "Confirm cancellation"}
          </button>
        </div>
      ) : (
        <button disabled={!!busy} onClick={() => setConfirming(true)} className={secondary}>
          Cancel renewal
        </button>
      ))}

      <button onClick={handleSignOut} disabled={!!busy || savingReminder} className={button + " border border-red-200 bg-red-50 text-red-700 hover:bg-red-100"}>
        Sign Out
      </button>
    </div>
  );
}
