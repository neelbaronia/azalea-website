import { Buffer } from "node:buffer";

type Money = { currency_code: string; value: string };
type Payment = { amount: Money; time: string };

export type PayPalTransaction = {
  id: string;
  status: string;
  time: string;
  amount_with_breakdown: { gross_amount: Money };
};

export type PayPalSubscription = {
  id: string;
  status: "APPROVAL_PENDING" | "APPROVED" | "ACTIVE" | "SUSPENDED" | "CANCELLED" | "EXPIRED";
  plan_id: string;
  custom_id: string;
  plan_overridden?: boolean;
  create_time?: string;
  status_update_time?: string;
  start_time?: string;
  update_time?: string;
  billing_info?: {
    last_payment?: Payment;
    last_failed_payment?: Payment & { next_payment_retry_time?: string };
    next_billing_time?: string;
    failed_payments_count?: number;
    outstanding_balance?: Money;
  };
  links?: { rel: string; href: string; method?: string }[];
};

type Plan = {
  id: string;
  status: string;
  billing_cycles: {
    frequency: { interval_unit: string; interval_count: number };
    tenure_type: string;
    total_cycles: number;
    pricing_scheme: { fixed_price?: Money };
  }[];
  payment_preferences?: { setup_fee?: Money; auto_bill_outstanding?: boolean };
  taxes?: { percentage: string; inclusive?: boolean };
};

function configuration() {
  if (typeof window !== "undefined") throw new Error("PayPal is server-only");
  const {
    PAYPAL_MODE: mode, PAYPAL_PLAN_ID: planId, PAYPAL_CLIENT_ID: clientId,
    PAYPAL_CLIENT_SECRET: secret, PAYPAL_WEBHOOK_ID: webhookId,
  } = process.env;
  const live = process.env.VERCEL_ENV === "production";
  // Deployment previews can share production Supabase environment variables.
  // Sandbox approvals must never grant access in the live reader database.
  if (!live && [process.env.SUPABASE_URL, process.env.NEXT_PUBLIC_SUPABASE_URL]
      .some(url => url?.includes("axdlviqeffqkfsmiajyx.supabase.co"))) return null;
  if (
    mode !== (live ? "live" : "sandbox") ||
    !planId || !/^P-[A-Z0-9]{1,48}$/.test(planId) ||
    !clientId?.trim() || !secret?.trim() || !webhookId?.trim()
  ) return null;
  const domain = live ? "paypal.com" : "sandbox.paypal.com";
  return { planId, clientId, secret, webhookId, domain };
}

export function paypalEnabled() {
  return configuration() !== null;
}

async function connect() {
  const config = configuration();
  if (!config) throw new Error("PayPal is unavailable");
  const base = `https://api-m.${config.domain}/v1`;
  const basic = Buffer.from(`${config.clientId}:${config.secret}`).toString("base64");
  async function send(path: string, init: RequestInit) {
    const res = await fetch(base + path, {
      ...init, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) throw new Error(`PayPal request failed (${res.status})`);
    return res;
  }
  const response = await send("/oauth2/token", {
    method: "POST",
    headers: { Authorization: `Basic ${basic}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: "grant_type=client_credentials",
  });
  const token = (await response.json()).access_token;
  if (typeof token !== "string" || !token) throw new Error("Missing PayPal access token");

  async function request(path: string, body?: string, headers?: Record<string, string>) {
    return send(path, {
      method: body === undefined ? "GET" : "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...headers },
      body,
    });
  }
  return { request, planId: config.planId, webhookId: config.webhookId };
}

function subscriptionPath(id: string) {
  if (!/^I-[A-Z0-9]{1,48}$/.test(id)) throw new Error("Invalid PayPal subscription ID");
  return `/billing/subscriptions/${id}`;
}

function validateSubscription(sub: PayPalSubscription, planId: string) {
  if (sub.plan_id !== planId || sub.plan_overridden || !sub.custom_id || !sub.status) {
    throw new Error("Unexpected PayPal subscription");
  }
  subscriptionPath(sub.id);
  return sub;
}

export async function getPayPalSubscription(id: string): Promise<PayPalSubscription> {
  const path = subscriptionPath(id);
  const { request, planId } = await connect();
  const res = await request(path + "?fields=last_failed_payment");
  const sub = validateSubscription(await res.json(), planId);
  if (sub.id !== id) throw new Error("Mismatched PayPal subscription ID");
  return sub;
}

export async function getPayPalTransactions(
  id: string, from: Date, to: Date,
): Promise<PayPalTransaction[]> {
  const path = subscriptionPath(id);
  if (!(from.getTime() < to.getTime())) throw new Error("Invalid PayPal transaction period");
  const query = new URLSearchParams({ start_time: from.toISOString(), end_time: to.toISOString() });
  const { request } = await connect();
  const response = await request(`${path}/transactions?${query}`);
  const page = await response.json();
  // An omitted transactions array is unambiguous only with an explicit zero count.
  const rows = page?.transactions === undefined && page?.total_items === 0 ? [] : page?.transactions;
  if (
    !Array.isArray(rows) ||
    (page.total_items !== undefined && page.total_items !== rows.length) ||
    (page.total_pages !== undefined && page.total_pages !== 1 && !(page.total_pages === 0 && !rows.length)) ||
    (page.links !== undefined && (!Array.isArray(page.links) ||
      page.links.some((link: { rel?: string }) => !link?.rel || link.rel === "next" || link.rel === "prev")))
  ) throw new Error("Invalid or incomplete PayPal transaction list");

  const ids = new Set<string>();
  return rows.map(row => {
    const gross = row?.amount_with_breakdown?.gross_amount;
    if (
      typeof row?.id !== "string" || !row.id.trim() || ids.has(row.id) ||
      typeof row.status !== "string" || !row.status.trim() ||
      typeof row.time !== "string" || !Number.isFinite(Date.parse(row.time)) ||
      typeof gross?.currency_code !== "string" || !/^[A-Z]{3}$/.test(gross.currency_code) ||
      typeof gross.value !== "string" || !/^-?(?:\d+|\d*\.\d+)$/.test(gross.value)
    ) throw new Error("Invalid PayPal transaction");
    ids.add(row.id);
    // Omit unrelated payer data such as the buyer's name and email.
    return {
      id: row.id, status: row.status, time: row.time,
      amount_with_breakdown: { gross_amount: { currency_code: gross.currency_code, value: gross.value } },
    };
  });
}

export function getApprovalUrl(sub: PayPalSubscription): string | null {
  const config = configuration();
  const href = sub.links?.find(link => link.rel === "approve")?.href;
  if (!config || !href || sub.status !== "APPROVAL_PENDING") return null;
  try {
    const url = new URL(href);
    if (url.origin === `https://www.${config.domain}` && !url.username && !url.password) {
      return url.href;
    }
  } catch { /* Reject malformed provider links. */ }
  return null;
}

export async function createPayPalSubscription({
  userId, requestId, siteUrl,
}: { userId: string; requestId: string; siteUrl: string }): Promise<PayPalSubscription> {
  const origin = new URL(siteUrl);
  if (!userId || !requestId.trim() || (origin.protocol !== "https:" &&
    !(process.env.PAYPAL_MODE === "sandbox" && origin.protocol === "http:" && origin.hostname === "localhost"))) {
    throw new Error("Invalid PayPal checkout parameters");
  }
  const { request, planId } = await connect();
  const plan: Plan = await (await request(`/billing/plans/${planId}`)).json();
  const cycle = plan.billing_cycles?.[0];
  const price = cycle?.pricing_scheme?.fixed_price;
  if (
    plan.id !== planId || plan.status !== "ACTIVE" || plan.billing_cycles?.length !== 1 ||
    cycle?.tenure_type !== "REGULAR" || cycle.total_cycles !== 0 ||
    cycle.frequency?.interval_unit !== "MONTH" || cycle.frequency.interval_count !== 1 ||
    price?.currency_code !== "USD" || !/^9(?:\.0{1,2})?$/.test(price.value) ||
    plan.payment_preferences?.auto_bill_outstanding === true ||
    Number(plan.payment_preferences?.setup_fee?.value ?? 0) !== 0 ||
    (!plan.taxes?.inclusive && Number(plan.taxes?.percentage ?? 0) !== 0)
  ) throw new Error("Expected a recurring PayPal plan at USD 9 per month");

  const response = await request("/billing/subscriptions", JSON.stringify({
    plan_id: planId,
    custom_id: userId,
    application_context: {
      brand_name: "Azalea Audio",
      shipping_preference: "NO_SHIPPING",
      // Older approval links must not start billing without our final membership check.
      user_action: "CONTINUE",
      return_url: `${origin.origin}/api/paypal/return`,
      cancel_url: `${origin.origin}/subscribe?canceled=true`,
    },
  }), { "PayPal-Request-Id": requestId, Prefer: "return=representation" });
  const sub = validateSubscription(await response.json(), planId);
  if (sub.custom_id !== userId) throw new Error("Mismatched PayPal subscription owner");
  return sub;
}

export async function activatePayPalSubscription(id: string): Promise<void> {
  const path = subscriptionPath(id);
  const { request } = await connect();
  await request(path + "/activate", JSON.stringify({ reason: "Reader confirmed Azalea membership" }));
}

// PayPal permits cancellation only for active or suspended subscriptions.
export async function cancelPayPalSubscription(id: string): Promise<void> {
  const path = subscriptionPath(id);
  const { request } = await connect();
  await request(path + "/cancel", JSON.stringify({ reason: "Reader canceled Azalea membership" }));
}

export async function verifyPayPalWebhook(headers: Headers, raw: string): Promise<boolean> {
  const fields = {
    auth_algo: headers.get("paypal-auth-algo"),
    cert_url: headers.get("paypal-cert-url"),
    transmission_id: headers.get("paypal-transmission-id"),
    transmission_sig: headers.get("paypal-transmission-sig"),
    transmission_time: headers.get("paypal-transmission-time"),
  };
  if (Object.values(fields).some(value => !value?.trim())) return false;
  try {
    const event = JSON.parse(raw);
    if (!event || typeof event !== "object" || Array.isArray(event)) return false;
  } catch { return false; }
  const { request, webhookId } = await connect();
  // PayPal signs the original JSON. Re-serializing can change whitespace or numbers.
  const prefix = JSON.stringify({ ...fields, webhook_id: webhookId }).slice(0, -1);
  const res = await request("/notifications/verify-webhook-signature",
    `${prefix},"webhook_event":${raw}}`);
  return (await res.json()).verification_status === "SUCCESS";
}
