"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CreditCard, LoaderCircle } from "lucide-react";

type Action = "stripe/checkout" | "paypal/checkout" | "paypal/activate";

function destination(value: unknown, action: Action) {
  if (typeof value !== "string") return null;
  const url = new URL(value, location.origin);
  if (url.username || url.password) return null;
  if (url.origin === location.origin && ["/account", "/subscribe"].includes(url.pathname)) return url.href;
  if (action === "stripe/checkout" && url.origin === "https://checkout.stripe.com") return url.href;
  if (action === "paypal/checkout" && ["https://www.paypal.com", "https://www.sandbox.paypal.com"].includes(url.origin)) return url.href;
  return null;
}

export default function SubscribeButton({
  mode,
  subscriptionId,
}: {
  mode: "choose" | "confirm" | "automatic";
  subscriptionId?: string;
}) {
  const [busy, setBusy] = useState<Action | null>(mode === "automatic" ? "stripe/checkout" : null);
  const [error, setError] = useState("");
  const pending = useRef<AbortController | null>(null);

  const start = useCallback(async (action: Action) => {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setError("");
    setBusy(action);
    const activating = action === "paypal/activate";
    const timeout = window.setTimeout(() => controller.abort(), 45000);
    try {
      const response = await fetch("/api/" + action, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(activating ? { subscriptionId } : {}),
        signal: controller.signal,
      });
      const data = await response.json();
      if (pending.current !== controller) return;
      const url = response.ok && destination(data.url, action);
      if (!url) {
        if (typeof data.error === "string" && data.error) {
          setError(data.error);
          pending.current = null;
          setBusy(null);
          return;
        }
        throw new Error("Missing checkout link");
      }
      // Don't send Back through the auto-redirect or a completed confirmation.
      if (mode === "choose") location.assign(url);
      else location.replace(url);
    } catch {
      if (pending.current !== controller) return;
      pending.current = null;
      setBusy(null);
      setError(activating
        ? "We couldn’t confirm your payment. Check your account before trying again."
        : "Could not start checkout. Please try again.");
    } finally {
      window.clearTimeout(timeout);
    }
  }, [mode, subscriptionId]);

  useEffect(() => {
    const stop = () => {
      pending.current?.abort();
      pending.current = null;
    };
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) setBusy(null);
    };
    window.addEventListener("pagehide", stop);
    window.addEventListener("pageshow", restore);
    const timer = mode === "automatic" ? window.setTimeout(() => void start("stripe/checkout"), 0) : undefined;
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("pagehide", stop);
      window.removeEventListener("pageshow", restore);
      stop();
    };
  }, [mode, start]);

  function button(action: Action, label: string, color: string) {
    return (
      <button
        type="button"
        onClick={() => void start(action)}
        disabled={busy !== null}
        className={`flex min-h-14 w-full items-center justify-center gap-2 rounded-xl px-3 py-3 text-base font-bold transition disabled:cursor-wait disabled:opacity-70 ${color}`}
      >
        {busy === action ? (
          <>
            <LoaderCircle aria-hidden size={18} className="motion-safe:animate-spin" />
            {action === "paypal/activate" ? "Confirming payment…" : "Redirecting to checkout…"}
          </>
        ) : (
          <>
            {action === "stripe/checkout" && <CreditCard aria-hidden size={19} />}
            {label}
          </>
        )}
      </button>
    );
  }

  return (
    <div className="space-y-4" aria-busy={busy !== null}>
      {error && <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      {mode !== "confirm" && (
        <div>
          {button("stripe/checkout", mode === "automatic" ? "Continue to Stripe" : "Card or digital wallet", "bg-[#27213f] text-white hover:bg-[#393157]")}
          <p className="mt-3 text-center text-sm leading-relaxed text-[#525d56]">
            Stripe accepts credit and debit cards. Apple Pay, Google Pay and Link appear when available.
          </p>
        </div>
      )}
      {mode === "choose" && (
        <>
          <div className="flex items-center gap-3 text-xs text-gray-500" aria-hidden>
            <span className="h-px flex-1 bg-gray-200" />or<span className="h-px flex-1 bg-gray-200" />
          </div>
          {button("paypal/checkout", "Continue with PayPal", "bg-[#ffc439] text-[#003087] hover:bg-[#f5b82e]")}
        </>
      )}
      {mode === "confirm" && button("paypal/activate", "Subscribe for $9 USD/month", "bg-[#1f6b4e] text-white hover:bg-[#184f3a]")}
    </div>
  );
}
