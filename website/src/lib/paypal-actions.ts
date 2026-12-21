import { createHash } from "node:crypto";
import { billingError, closeStripeCheckout, existingBilling, withBillingLock, type Admin } from "@/lib/billing";
import { getMembershipAccess } from "@/lib/membership-access";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  activatePayPalSubscription, cancelPayPalSubscription, createPayPalSubscription,
  getApprovalUrl, getPayPalSubscription, paypalEnabled,
} from "@/lib/paypal";
import { checkOwner, findPayPalRow, syncPayPal, type PayPalRow } from "@/lib/paypal-membership";

type Action = "checkout" | "activate" | "cancel" | "refresh";
const account = () => Response.json({ url: "/account" });
const processing = () => Response.json({ url: "/account?paypal=processing" });
const unavailable = () => billingError("This PayPal checkout is unavailable. Return to your account and try again.", 409);

async function latest(admin: Admin, userId: string): Promise<PayPalRow | null> {
  const { data, error } = await admin.from("subscriptions").select("*").eq("user_id", userId)
    .not("paypal_subscription_id", "is", null).order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (error) throw new Error("PayPal billing history unavailable");
  return data;
}

async function start(admin: Admin, userId: string, siteUrl: string) {
  const prior = await latest(admin, userId);
  if (prior && ["APPROVED", "APPROVAL_PENDING"].includes(prior.paypal_status)) {
    const sub = await getPayPalSubscription(prior.paypal_subscription_id);
    checkOwner(prior, sub);
    if (sub.status === "APPROVED") {
      return Response.json({ url: "/subscribe?paypal=confirm&subscription_id=" + sub.id });
    }
    if (sub.status !== "APPROVAL_PENDING") {
      await syncPayPal(admin, prior, sub);
      return account();
    }
    const url = getApprovalUrl(sub);
    if (url && Date.now() - Date.parse(prior.created_at) < 2 * 3600000) return Response.json({ url });
  }
  // Repeat the same idempotency key on transport or DB failure. Only the newest
  // persisted approval can be confirmed, even if an older tab remains open.
  const requestId = createHash("sha256")
    .update([userId, process.env.PAYPAL_PLAN_ID, prior?.paypal_subscription_id ?? "first"].join(":"))
    .digest("hex").slice(0, 36);
  const sub = await createPayPalSubscription({ userId, requestId, siteUrl });
  const url = getApprovalUrl(sub);
  if (!url) throw new Error("Missing approval URL");
  const { error } = await admin.from("subscriptions").insert({
    user_id: userId, paypal_subscription_id: sub.id, paypal_plan_id: sub.plan_id,
    paypal_status: sub.status, status: "incomplete",
  });
  if (error) throw new Error("Could not register PayPal checkout");
  return Response.json({ url });
}

export async function paypalAction(request: Request, action: Action) {
  if (!paypalEnabled()) return billingError("PayPal is unavailable. Please use a card or digital wallet.", 503);
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL;
  if (!siteUrl || request.headers.get("origin") !== new URL(siteUrl).origin ||
      request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") {
    return billingError("Please retry from your account.", 403);
  }
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return billingError("Please sign in again.", 401);
  const body = await request.json().catch(() => null);
  const id = body?.subscriptionId;
  if (action !== "checkout" && (typeof id !== "string" || !/^I-[A-Z0-9]{1,48}$/.test(id))) {
    return billingError("Invalid subscription.", 400);
  }
  const admin = createAdminClient();
  try {
    return await withBillingLock(admin, user.id, async () => {
      if (action === "checkout" || action === "activate") {
        if ((await getMembershipAccess(supabase)).has_access || await existingBilling(admin, user.id)) {
          return account();
        }
      }
      if (action === "checkout") return start(admin, user.id, siteUrl);
      const row = await findPayPalRow(admin, id);
      if (!row || row.user_id !== user.id) return unavailable();
      let sub = await getPayPalSubscription(id);
      checkOwner(row, sub);

      if (action === "cancel" && ["ACTIVE", "SUSPENDED"].includes(sub.status)) {
        await cancelPayPalSubscription(id);
        sub = await getPayPalSubscription(id);
        if (sub.status !== "CANCELLED" && sub.status !== "EXPIRED") return processing();
      }
      if (action === "activate") {
        if (sub.status !== "APPROVED" || (await latest(admin, user.id))?.paypal_subscription_id !== id) {
          return unavailable();
        }
        if (!await closeStripeCheckout(admin, user.id)) return account();
        // Persist intent before the irreversible provider call. In a timeout,
        // keep both checkouts blocked until a refresh reconciles the mandate.
        const { error } = await admin.from("subscriptions").update({ paypal_status: "ACTIVATING" })
          .eq("user_id", user.id).eq("paypal_subscription_id", id).select("id").single();
        if (error) throw new Error("Unable to reserve checkout");
        try {
          await activatePayPalSubscription(id);
          sub = await getPayPalSubscription(id);
          if (sub.status === "APPROVED") return processing();
        } catch {
          return processing();
        }
      }
      if (row.paypal_status === "ACTIVATING" && sub.status === "APPROVED") {
        // Allow time for a lost activation response to settle before unlocking.
        const changedAt = Date.parse(row.updated_at ?? "");
        if (!Number.isFinite(changedAt) || Date.now() - changedAt < 180000) return processing();
      }
      const status = await syncPayPal(admin, row, sub);
      return status === "incomplete" && sub.status === "ACTIVE" ? processing() : account();
    });
  } catch {
    console.error("PayPal billing action failed", action);
    return billingError("We couldn’t confirm your PayPal status. Check your account before trying again.");
  }
}
