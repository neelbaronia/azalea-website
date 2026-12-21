import { type Admin } from "@/lib/billing";
import { getPayPalTransactions, type PayPalSubscription, type PayPalTransaction } from "@/lib/paypal";

export type PayPalRow = {
  user_id: string;
  paypal_subscription_id: string;
  paypal_plan_id: string;
  paypal_status: string;
  status: string;
  current_period_start?: string | null;
  current_period_end?: string | null;
  created_at: string;
  updated_at?: string;
};

export async function findPayPalRow(admin: Admin, id: string): Promise<PayPalRow | null> {
  const { data, error } = await admin.from("subscriptions").select("*")
    .eq("paypal_subscription_id", id).maybeSingle();
  if (error) throw new Error("Failed to load PayPal subscription");
  return data;
}

export function checkOwner(row: PayPalRow, sub: PayPalSubscription) {
  if (sub.id !== row.paypal_subscription_id || sub.plan_id !== row.paypal_plan_id ||
      sub.custom_id !== row.user_id || sub.plan_overridden) throw new Error("Mismatched PayPal membership");
}

const day = 86400000;
const ended = ["CANCELLED", "EXPIRED"];

// A failed renewal can move next_billing_time forward without a payment.
// Never extend a paid-through date unless there's a new completed transaction.
export function paidPeriod(row: PayPalRow, sub: PayPalSubscription, sales: PayPalTransaction[], now: number) {
  const last = sales.filter(s => ["COMPLETED", "REFUNDED", "REVERSED", "PARTIALLY_REFUNDED"].includes(s.status))
    .filter(s => Date.parse(s.time) <= now)
    .sort((a, b) => Date.parse(b.time) - Date.parse(a.time))[0];
  if (!last || !["COMPLETED", "PARTIALLY_REFUNDED"].includes(last.status)) return null;
  const gross = last.amount_with_breakdown.gross_amount;
  if (gross.currency_code !== "USD" || Number(gross.value) !== 9) return null;
  const start = Date.parse(last.time);
  const knownEnd = Date.parse(row.current_period_end ?? "");
  const next = Date.parse(sub.billing_info?.next_billing_time ?? "");
  let end = knownEnd;
  if (Date.parse(row.current_period_start ?? "") !== start || !Number.isFinite(end)) {
    if (next > start && next <= start + 32 * day) {
      end = next;
    } else {
      // PayPal can omit the renewal date on a cancelled subscription.
      const d = new Date(start);
      const date = d.getUTCDate();
      d.setUTCMonth(d.getUTCMonth() + 1, 1);
      d.setUTCDate(Math.min(date, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth()+1, 0)).getUTCDate()));
      end = d.getTime();
    }
  }
  return { start: new Date(start).toISOString(), end: new Date(end).toISOString(), paid: end > now };
}

export async function syncPayPal(
  admin: Admin, row: PayPalRow, sub: PayPalSubscription, expectedSale?: string,
) {
  checkOwner(row, sub);
  const now = Date.now();
  const terminal = ended.includes(sub.status);
  if (ended.includes(row.paypal_status) && !terminal) throw new Error("Cannot reopen a canceled subscription");
  const pending = ["APPROVAL_PENDING", "APPROVED"].includes(sub.status);
  if (pending && !["APPROVAL_PENDING", "APPROVED", "ACTIVATING"].includes(row.paypal_status)) {
    throw new Error("Unexpected subscription regression");
  }
  const sales = pending ? [] : await getPayPalTransactions(sub.id, new Date(now - 33 * day), new Date(now));
  if (expectedSale && !sales.some(s => s.id === expectedSale && s.status !== "PENDING")) {
    throw new Error("Payment has not settled yet");
  }
  if (row.status === "active" && Date.parse(row.current_period_end ?? "") > now &&
      !sales.some(s => Date.parse(s.time) >= Date.parse(row.current_period_start ?? ""))) {
    throw new Error("Missing previously paid period");
  }
  const ledger = sales.flatMap(sale => {
    const amount = sale.amount_with_breakdown.gross_amount;
    if (amount.currency_code !== "USD" || Number(amount.value) <= 0 ||
      !["COMPLETED", "REFUNDED", "REVERSED", "PARTIALLY_REFUNDED"].includes(sale.status)) return [];
    return [{
      sale_id: sale.id, paypal_subscription_id: sub.id, paid_at: sale.time,
      amount_cents: Math.round(Number(amount.value) * 100),
      reversed: ["REFUNDED", "REVERSED"].includes(sale.status),
    }];
  });
  if (ledger.length) {
    const { error } = await admin.from("paypal_sales").upsert(ledger, { onConflict: "sale_id" });
    if (error) throw new Error("Failed to record PayPal transactions");
  }
  const period = paidPeriod(row, sub, sales, now);
  // An ACTIVE mandate alone, even from a signed event, is not proof of payment.
  const status = period?.paid && (sub.status === "ACTIVE" || terminal) ? "active" :
    terminal ? "canceled" : sub.status === "SUSPENDED" ? "paused" :
    sub.status === "ACTIVE" && (period || sub.billing_info?.failed_payments_count) ? "past_due" : "incomplete";
  const { error } = await admin.from("subscriptions").update({
    paypal_status: sub.status, status,
    cancel_at_period_end: terminal && status === "active",
    current_period_start: period?.start ?? null,
    current_period_end: period?.end ?? null,
  }).eq("user_id", row.user_id).eq("paypal_subscription_id", sub.id).select("id").single();
  if (error) throw new Error("Failed to update PayPal membership");
  if (status === "active" && row.status !== "active") {
    const { error } = await admin.auth.admin.updateUserById(row.user_id, { user_metadata: { pending_payment: false } });
    if (error) console.error("PayPal membership synced but pending flag not cleared");
  }
  return status;
}
