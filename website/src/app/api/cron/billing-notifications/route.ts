import { timingSafeEqual } from "node:crypto";
import { getBillingStripe } from "@/lib/billing";
import { sendBillingNotifications } from "@/lib/billing-notifications";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  const header = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from("Bearer " + secret);
  if (!secret || process.env.VERCEL_ENV !== "production" ||
      header.length !== expected.length || !timingSafeEqual(header, expected)) {
    return new Response(null, { status: 401 });
  }

  try {
    const price = process.env.STRIPE_PRICE_ID?.trim();
    if (!price) throw new Error("No membership price");
    const result = await sendBillingNotifications(getBillingStripe(), createAdminClient(), price);
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch {
    // The next invocation scans the overlap again, including failed mail enqueues.
    console.error("Billing notification scan failed");
    return new Response(null, { status: 503 });
  }
}
