import { NextRequest } from "next/server";
import Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/stripe/webhook/route";
import { createAdminClient } from "@/lib/supabase/admin";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

const stripe = new Stripe("sk_test_fixture");
const secret = "whsec_test_fixture";
const upsert = vi.fn(async () => ({ error: null }));
const updateUserById = vi.fn();
const deleteUser = vi.fn();

function deliver(type: string, object: object, signingSecret = secret) {
  const payload = JSON.stringify({ type, data: { object } });
  const signature = stripe.webhooks.generateTestHeaderString({ payload, secret: signingSecret });
  return POST(new NextRequest("https://example.com/api/stripe/webhook", {
    method: "POST", body: payload, headers: { "stripe-signature": signature },
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("VERCEL_ENV", "preview");
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_fixture");
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", secret);
  const profiles = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    maybeSingle: async () => ({ data: { id: "reader" }, error: null }),
  };
  vi.mocked(createAdminClient).mockReturnValue({
    from: (table: string) => table === "profiles" ? profiles : { upsert },
    auth: { admin: {
      getUserById: async () => ({ data: { user: { user_metadata: { pending_payment: true } } } }),
      updateUserById,
      deleteUser,
    } },
  } as unknown as ReturnType<typeof createAdminClient>);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("Stripe account retention", () => {
  const session = { mode: "subscription", customer: "cus_reader" };

  it("acknowledges expired sessions without accessing the account, including retries", async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      expect((await deliver("checkout.session.expired", session)).status).toBe(200);
    }
    expect(createAdminClient).not.toHaveBeenCalled();
  });

  it("still checks signatures for expired sessions", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await deliver("checkout.session.expired", session, "wrong_secret")).status).toBe(400);
    expect(createAdminClient).not.toHaveBeenCalled();
  });

  it("asks Stripe to retry a failed subscription write", async () => {
    upsert.mockRejectedValueOnce(new Error("temporarily unavailable"));
    const res = await deliver("customer.subscription.deleted", {
      id: "sub_reader", customer: "cus_reader", status: "canceled", items: { data: [] },
    });
    expect(res.status).toBe(503);
  });

  it.each([
    ["updated", "incomplete_expired", "canceled"],
    ["deleted", "canceled", "canceled"],
    ["created", "active", "active"],
    ["updated", "trialing", "trialing"],
  ])("keeps the account on subscription.%s with status %s", async (event, status, stored) => {
    vi.spyOn(Object.getPrototypeOf(stripe.subscriptions), "retrieve").mockResolvedValue({
      id: "sub_reader", customer: "cus_reader", status, items: { data: [] },
    } as unknown as Stripe.Response<Stripe.Subscription>);
    const result = await deliver(`customer.subscription.${event}`, {
      id: "sub_reader", customer: "cus_reader", status, items: { data: [] },
    });
    expect(result.status).toBe(200);
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({ user_id: "reader", stripe_subscription_id: "sub_reader", status: stored }),
      { onConflict: "stripe_subscription_id" },
    );
    expect(deleteUser).not.toHaveBeenCalled();
    if (stored === "canceled") {
      expect(updateUserById).not.toHaveBeenCalled();
    } else {
      expect(updateUserById).toHaveBeenCalledWith("reader", { user_metadata: { pending_payment: false } });
    }
  });
});
