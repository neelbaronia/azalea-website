import { billingError, withBillingLock, type Admin } from "@/lib/billing";
import { getPayPalSubscription, paypalEnabled, verifyPayPalWebhook } from "@/lib/paypal";
import { findPayPalRow, syncPayPal } from "@/lib/paypal-membership";
import { createAdminClient } from "@/lib/supabase/admin";

const received = () => Response.json({ received: true });

async function saleSubscription(admin: Admin, sale: string) {
  const { data, error } = await admin.from("paypal_sales").select("paypal_subscription_id")
    .eq("sale_id", sale).maybeSingle();
  if (error) throw new Error("Could not look up sale");
  return data?.paypal_subscription_id;
}

export async function POST(request: Request) {
  if (!paypalEnabled()) return billingError();
  const raw = await request.text();
  try {
    if (!await verifyPayPalWebhook(request.headers, raw)) return billingError("Invalid signature", 400);
    const { event_type: type, resource } = JSON.parse(raw);
    const payment = ["PAYMENT.SALE.COMPLETED", "PAYMENT.SALE.REVERSED", "PAYMENT.SALE.REFUNDED"].includes(type);
    if (!payment && !/^BILLING\.SUBSCRIPTION\.(ACTIVATED|UPDATED|EXPIRED|CANCELLED|SUSPENDED|PAYMENT\.FAILED|RE-ACTIVATED)$/.test(type)) {
      return received();
    }
    const admin = createAdminClient();
    const sale = resource?.sale_id ?? resource?.id;
    const id = payment ? resource?.billing_agreement_id ?? (sale && await saleSubscription(admin, sale)) : resource?.id;
    if (typeof id !== "string" || !/^I-[A-Z0-9]{1,48}$/.test(id)) return received();
    const row = await findPayPalRow(admin, id);
    if (!row) return received(); // Other apps and deleted profiles.
    return await withBillingLock(admin, row.user_id, async () => {
      const current = await findPayPalRow(admin, id);
      if (!current) return received();
      const sub = await getPayPalSubscription(id);
      if (current.paypal_status === "ACTIVATING" && sub.status === "APPROVED") return billingError();
      // Fetch current mandate and transaction status. Out-of-order events
      // and webhook retries cannot replay a payment or extend its duration.
      const recent = Date.parse(resource?.create_time) > Date.now() - 32 * 86400000;
      await syncPayPal(admin, current, sub, type === "PAYMENT.SALE.COMPLETED" && recent ? sale : undefined);
      return received();
    });
  } catch {
    console.error("PayPal webhook reconciliation failed");
    return billingError();
  }
}
