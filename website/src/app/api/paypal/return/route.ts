import { NextResponse } from "next/server";

// GET never charges the reader. The confirmation page requires a signed-in POST.
export async function GET(request: Request) {
  const id = new URL(request.url).searchParams.get("subscription_id");
  const to = new URL("/subscribe", process.env.NEXT_PUBLIC_SITE_URL);
  to.searchParams.set("paypal", "confirm");
  if (id && /^I-[A-Z0-9]{1,48}$/.test(id)) to.searchParams.set("subscription_id", id);
  return NextResponse.redirect(to, { status: 303, headers: { "Cache-Control": "no-store" } });
}
