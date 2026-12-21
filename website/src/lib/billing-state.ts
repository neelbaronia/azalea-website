export type BillingStatus = {
  status: string;
  paypal_status?: string | null;
  current_period_end?: string | null;
};

// A provider may retry a renewal even when current membership access has lapsed.
export function blocksCheckout(row: BillingStatus): boolean {
  if (row.paypal_status) {
    if (["ACTIVE", "ACTIVATING", "SUSPENDED"].includes(row.paypal_status)) return true;
    return row.status === "active" && Date.parse(row.current_period_end ?? "") > Date.now();
  }
  return ["active", "trialing", "past_due", "unpaid", "paused"].includes(row.status);
}
