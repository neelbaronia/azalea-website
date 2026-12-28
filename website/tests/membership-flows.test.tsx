import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST as checkout } from "@/app/api/stripe/checkout/route";
import SubscribePage from "@/app/subscribe/page";
import AccountPage from "@/app/account/page";
import { AUDIO_APP_ICON } from "@/lib/audio-branding";

const mocks = vi.hoisted(() => ({
  userClient: {} as unknown,
  adminClient: {} as unknown,
  createAdmin: vi.fn(),
  stripeConstructor: vi.fn(),
  stripe: {
    prices: { retrieve: vi.fn() },
    customers: { create: vi.fn(), retrieve: vi.fn() },
    subscriptions: { list: vi.fn() },
    checkout: { sessions: { create: vi.fn(), list: vi.fn(), expire: vi.fn() } },
  },
}));

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => mocks.userClient }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => {
  mocks.createAdmin();
  return mocks.adminClient;
} }));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({ auth: { signOut: vi.fn() } }) }));
vi.mock("stripe", () => ({ default: class {
  constructor() { mocks.stripeConstructor(); return mocks.stripe; }
} }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => { throw new Error(`REDIRECT:${url}`); },
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("next/image", () => ({ default: (props: React.ImgHTMLAttributes<HTMLImageElement>) => React.createElement("img", { src: props.src, alt: props.alt }) }));
vi.mock("next/link", () => ({ default: (props: React.AnchorHTMLAttributes<HTMLAnchorElement>) => React.createElement("a", props) }));

type QueryResult = { data: unknown; error: unknown };
const noAccess = { has_access: false, source: null, expires_at: null };
const legacyAccess = { has_access: true, source: "grandfathered", expires_at: null };

function fixture({
  membership = legacyAccess as unknown,
  membershipError = null as unknown,
  signedIn = true,
  pending = true,
  subscription = { data: null, error: null } as QueryResult,
  profile = { data: { id: "legacy-user", full_name: "Reader", stripe_customer_id: null }, error: null } as QueryResult,
} = {}) {
  const update = vi.fn(() => ({ eq: async () => ({ error: null }) }));
  const from = vi.fn((table: string) => {
    const result = table === "subscriptions" ? subscription : profile;
    const query = {
      select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
      update, in: vi.fn().mockReturnThis(),
      order: vi.fn(async () => ({ data: result.data ? [result.data] : [], error: result.error })),
      limit: vi.fn().mockReturnThis(),
      single: vi.fn(async () => result), maybeSingle: vi.fn(async () => result),
    };
    return query;
  });
  const deleteUser = vi.fn(async () => ({ error: null }));
  const auth = {
    getUser: vi.fn(async () => ({ data: { user: signedIn ? { id: "legacy-user", email: "reader@example.com", user_metadata: { pending_payment: pending } } : null }, error: null })),
    signOut: vi.fn(),
    admin: {
      getUserById: vi.fn(async () => ({ data: { user: { user_metadata: { pending_payment: true } } }, error: null })),
      deleteUser,
    },
  };
  mocks.userClient = { auth, from, rpc: vi.fn(async () => ({ data: membership, error: membershipError })) };
  mocks.adminClient = { auth, from };
  return { from, deleteUser, update, signOut: auth.signOut };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_fixture");
  vi.stubEnv("STRIPE_PRICE_ID", "price_fixture");
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://example.com");
  vi.stubEnv("VERCEL_ENV", "preview");
  mocks.stripe.customers.retrieve.mockResolvedValue({ metadata: { supabase_user_id: "legacy-user" } });
  mocks.stripe.customers.create.mockResolvedValue({ id: "cus_fixture" });
  mocks.stripe.checkout.sessions.list.mockResolvedValue({ data: [] });
  mocks.stripe.subscriptions.list.mockResolvedValue({ data: [] });
  mocks.stripe.prices.retrieve.mockResolvedValue({ active: true, type: "recurring", livemode: false });
  mocks.stripe.checkout.sessions.create.mockResolvedValue({ url: "https://checkout.stripe.com/fixture" });
  fixture();
});

const linkedProfile = { data: { stripe_customer_id: "cus_fixture" }, error: null };
const openSession = {
  payment_method_types: ["card", "link"], id: "cs_open", customer: "cus_fixture", client_reference_id: "legacy-user",
  status: "open", mode: "subscription", livemode: false, expires_at: 4102444800,
  url: "https://checkout.stripe.com/existing",
  line_items: { data: [{ price: { id: "price_fixture" }, quantity: 1 }], has_more: false },
};

describe("checkout protection", () => {
  it.each([legacyAccess, { has_access: true, source: "subscription", expires_at: null }])("returns the account for existing membership without starting Stripe: %j", async (membership) => {
    fixture({ membership });
    const response = await checkout();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ url: "/account" });
    expect(mocks.stripeConstructor).not.toHaveBeenCalled();
    expect(mocks.createAdmin).not.toHaveBeenCalled();
  });

  it("blocks checkout on membership lookup failure", async () => {
    fixture({ membership: null, membershipError: { code: "timeout" } });
    expect((await checkout()).status).toBe(503);
    expect(mocks.stripeConstructor).not.toHaveBeenCalled();
  });

  it("blocks checkout on a subscription lookup error", async () => {
    fixture({ membership: noAccess, subscription: { data: null, error: { code: "timeout" } } });
    expect((await checkout()).status).toBe(503);
    expect(mocks.stripe.checkout.sessions.create).not.toHaveBeenCalled();
  });

  it("blocks checkout on a billing profile lookup error", async () => {
    fixture({ membership: noAccess, profile: { data: null, error: { code: "timeout" } } });
    expect((await checkout()).status).toBe(503);
    expect(mocks.stripe.customers.create).not.toHaveBeenCalled();
    expect(mocks.stripe.checkout.sessions.create).not.toHaveBeenCalled();
  });

  it("links a new customer before starting checkout and uses idempotency keys", async () => {
    const { update } = fixture({ membership: noAccess });
    const response = await checkout();
    expect(await response.json()).toEqual({ url: "https://checkout.stripe.com/fixture" });
    expect(update).toHaveBeenCalledWith({ stripe_customer_id: "cus_fixture" });
    expect(mocks.stripe.customers.create).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: { supabase_user_id: "legacy-user" } }),
      { idempotencyKey: expect.any(String) },
    );
    expect(mocks.stripe.checkout.sessions.create).toHaveBeenCalledWith(expect.objectContaining({
      mode: "subscription",
      payment_method_types: ["card", "link"],
      metadata: { azalea_flow: "membership_v1" },
      customer: "cus_fixture",
      client_reference_id: "legacy-user",
      line_items: [{ price: "price_fixture", quantity: 1 }],
    }), { idempotencyKey: expect.any(String) });
  });

  it("resumes this user's unexpired subscription checkout without creating another one", async () => {
    fixture({ membership: noAccess, profile: linkedProfile });
    mocks.stripe.checkout.sessions.list.mockResolvedValue({ data: [openSession] });
    expect(await (await checkout()).json()).toEqual({ url: openSession.url });
    expect(mocks.stripe.checkout.sessions.list).toHaveBeenCalledWith(expect.objectContaining({
      customer: "cus_fixture", expand: ["data.line_items"],
    }));
    expect(mocks.stripe.customers.create).not.toHaveBeenCalled();
    expect(mocks.stripe.checkout.sessions.create).not.toHaveBeenCalled();
  });

  it.each([
    { status: "expired" }, { expires_at: 1 }, { mode: "payment" }, { livemode: true },
    { customer: "cus_other" }, { client_reference_id: "another-user" },
    { line_items: { data: [{ price: { id: "old_price" }, quantity: 1 }] } },
  ])("replaces an expired or unrelated session on the same customer: %j", async change => {
    fixture({ membership: noAccess, profile: linkedProfile });
    mocks.stripe.checkout.sessions.list.mockResolvedValue({ data: [{ ...openSession, ...change }] });
    expect(await (await checkout()).json()).toEqual({ url: "https://checkout.stripe.com/fixture" });
    expect(mocks.stripe.customers.create).not.toHaveBeenCalled();
    expect(mocks.stripe.checkout.sessions.create).toHaveBeenCalledTimes(1);
  });

  it("retires an older card-only session before replacing it with wallet checkout", async () => {
    fixture({ membership: noAccess, profile: linkedProfile });
    mocks.stripe.checkout.sessions.list.mockResolvedValue({ data: [{ ...openSession, payment_method_types: ["card"] }] });
    expect((await checkout()).status).toBe(200);
    expect(mocks.stripe.checkout.sessions.expire).toHaveBeenCalledWith("cs_open");
    expect(mocks.stripe.checkout.sessions.create).toHaveBeenCalledOnce();
  });

  it("does not return payment links for a different Stripe customer owner", async () => {
    fixture({ membership: noAccess, profile: linkedProfile });
    mocks.stripe.customers.retrieve.mockResolvedValue({ metadata: { supabase_user_id: "other" } });
    expect((await checkout()).status).toBe(503);
    expect(mocks.stripe.checkout.sessions.list).not.toHaveBeenCalled();
    expect(mocks.stripe.checkout.sessions.create).not.toHaveBeenCalled();
  });

  it("does not offer another checkout when payment succeeded ahead of the webhook", async () => {
    fixture({ membership: noAccess, profile: linkedProfile });
    mocks.stripe.checkout.sessions.list.mockResolvedValue({ data: [openSession] });
    mocks.stripe.subscriptions.list.mockResolvedValue({ data: [{ status: "active" }] });
    expect(await (await checkout()).json()).toEqual({ url: "/account?success=true" });
    expect(mocks.stripe.checkout.sessions.create).not.toHaveBeenCalled();
  });
});

describe("subscribe and account pages", () => {
  it("uses the current iOS app icon on the account page", async () => {
    const html = renderToStaticMarkup(await AccountPage({}));
    expect(html).toContain(`src="${AUDIO_APP_ICON}"`);
    expect(html).not.toContain("/azalea-icon.webp");
    expect(mocks.stripeConstructor).not.toHaveBeenCalled();
  });

  it("redirects grandfathered members to account even after a canceled checkout", async () => {
    const { deleteUser } = fixture();
    await expect(SubscribePage({ searchParams: Promise.resolve({ canceled: "true" }) })).rejects.toThrow("REDIRECT:/account");
    expect(deleteUser).not.toHaveBeenCalled();
  });

  it.each([true, false])("keeps the reader signed in after cancellation (pending=%s)", async pending => {
    const { deleteUser, signOut } = fixture({ membership: noAccess, pending });
    const html = renderToStaticMarkup(await SubscribePage({ searchParams: Promise.resolve({ canceled: "true" }) }));
    expect(html).toContain("Your account is saved");
    expect(html).toContain('href="/subscribe"');
    expect(html).toContain("Resume checkout");
    expect(html).toContain('href="/account"');
    expect(html).not.toContain("Redirecting to checkout");
    expect(signOut).not.toHaveBeenCalled();
    expect(deleteUser).not.toHaveBeenCalled();
    expect(mocks.createAdmin).not.toHaveBeenCalled();
  });

  it("continues a reminder at checkout after signing in", async () => {
    fixture({ signedIn: false });
    await expect(SubscribePage({})).rejects.toThrow("REDIRECT:/login?next=/subscribe");
  });

  it("does not send a signed-out PayPal return straight back to checkout", async () => {
    fixture({ signedIn: false });
    await expect(SubscribePage({ searchParams: Promise.resolve({ paypal: "confirm", subscription_id: "I-ABC" }) }))
      .rejects.toThrow(/^REDIRECT:\/login$/);
  });

  it("sends signed-out readers back to login after cancellation", async () => {
    fixture({ signedIn: false });
    await expect(SubscribePage({ searchParams: Promise.resolve({ canceled: "true" }) })).rejects.toThrow(/^REDIRECT:\/login$/);
    expect(mocks.createAdmin).not.toHaveBeenCalled();
  });

  it("renders a retry message without checkout or deletion if access is unavailable", async () => {
    const { deleteUser } = fixture({ membership: null, membershipError: { code: "timeout" } });
    const html = renderToStaticMarkup(await SubscribePage({ searchParams: Promise.resolve({ canceled: "true" }) }));
    expect(html).toContain("Unable to check membership");
    expect(html).not.toContain("Continue to Stripe");
    expect(deleteUser).not.toHaveBeenCalled();
  });

  it("offers checkout again on the account page without enabling the library", async () => {
    fixture({ membership: noAccess, profile: linkedProfile });
    const html = renderToStaticMarkup(await AccountPage({}));
    expect(html).toContain("No active membership");
    expect(html).not.toContain("Manage Billing");
    expect(html).toContain("Resume checkout");
    expect(html).toContain('href="/subscribe"');
    expect(html).not.toContain("Download on iOS");
    const checkoutHtml = renderToStaticMarkup(await SubscribePage({}));
    expect(checkoutHtml).toContain("Sending you to checkout");
  });

  it.each(["incomplete", "canceled"])("hides billing for a %s Stripe checkout", async status => {
    fixture({ membership: noAccess, profile: linkedProfile,
      subscription: { data: { stripe_subscription_id: "sub_first", status }, error: null } });
    const html = renderToStaticMarkup(await AccountPage({}));
    expect(html).toContain("Resume checkout");
    expect(html).not.toContain("Manage Billing");
  });

  it("keeps the library locked when a payment return has no matching subscription", async () => {
    fixture({ membership: noAccess, profile: linkedProfile, subscription: { data: { status: "canceled" }, error: null } });
    mocks.stripe.subscriptions.list.mockResolvedValue({
      data: [{ status: "active", metadata: { supabase_user_id: "other-user" } }],
    });
    const html = renderToStaticMarkup(await AccountPage({ searchParams: Promise.resolve({ success: "true" }) }));
    expect(mocks.stripe.subscriptions.list).toHaveBeenCalledOnce();
    expect(html).toContain("Resume checkout");
    expect(html).toContain("Canceled");
    expect(html).not.toContain("Download on iOS");
  });

  it("shows grandfathered membership without inventing a paid subscription", async () => {
    fixture();
    const html = renderToStaticMarkup(await AccountPage({}));
    expect(html).toContain("Grandfathered access");
    expect(html).toContain("This access does not expire");
    expect(html).toContain("No paid subscription");
    expect(html).toContain("Download on iOS");
    expect(html).not.toContain("Subscribe Now");
    expect(html).not.toContain("Resume checkout");
    expect(html).not.toContain("Manage Billing");
  });

  it("keeps billing management for a grandfathered member who still pays", async () => {
    fixture({ profile: linkedProfile, subscription: { data: { stripe_subscription_id: "sub_reader", status: "active", cancel_at_period_end: false, current_period_end: "2099-12-01T00:00:00Z" }, error: null } });
    const html = renderToStaticMarkup(await AccountPage({}));
    expect(html).toContain("Grandfathered access");
    expect(html).toContain("Active");
    expect(html).toContain("Manage Billing");
    expect(html).not.toContain("Subscribe Now");
    expect(html).not.toContain("Resume checkout");
  });

  it("does not offer a subscription when membership lookup failed", async () => {
    fixture({ membership: null, membershipError: { code: "timeout" } });
    const html = renderToStaticMarkup(await AccountPage({}));
    expect(html).toContain("Membership status temporarily unavailable");
    expect(html).not.toContain("Subscribe Now");
    expect(html).not.toContain("Resume checkout");
  });
});
