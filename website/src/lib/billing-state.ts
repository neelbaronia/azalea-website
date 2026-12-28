export type BillingStatus = {
  status: string;
  paypal_status?: string | null;
  current_period_end?: string | null;
};

// A customer ID is created before checkout. Only these subscriptions have
// billing to manage, including renewals that may retry after access lapses.
export const STRIPE_BILLING_STATUSES = ["active", "trialing", "past_due", "unpaid", "paused"];

export function blocksCheckout(row: BillingStatus): boolean {
  if (row.paypal_status) {
    if (["ACTIVE", "ACTIVATING", "SUSPENDED"].includes(row.paypal_status)) return true;
    return row.status === "active" && Date.parse(row.current_period_end ?? "") > Date.now();
  }
  return STRIPE_BILLING_STATUSES.includes(row.status);
}
