// @vitest-environment jsdom
import React, { StrictMode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import SubscribePage from "@/app/subscribe/page";

const mocks = vi.hoisted(() => ({
  enabled: vi.fn(),
  fetch: vi.fn(),
  assign: vi.fn(),
  replace: vi.fn(),
}));

vi.mock("@/lib/paypal", () => ({ paypalEnabled: mocks.enabled }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: "reader" } } }) },
    rpc: async () => ({ data: { has_access: false, source: null, expires_at: null } }),
  }),
}));
vi.mock("next/image", () => ({
  default: ({ src, alt }: React.ImgHTMLAttributes<HTMLImageElement>) => React.createElement("img", { src, alt }),
}));
vi.mock("next/link", () => ({
  default: (props: React.AnchorHTMLAttributes<HTMLAnchorElement>) => React.createElement("a", props),
}));

const origin = "https://www.azalea-labs.com";
const stripeUrl = "https://checkout.stripe.com/c/pay/test";
const confirm = { paypal: "confirm", subscription_id: "I-123ABC" };

async function openPage(params: Record<string, string> = {}) {
  render(<StrictMode>{await SubscribePage({ searchParams: Promise.resolve(params) })}</StrictMode>);
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", mocks.fetch);
  vi.stubGlobal("location", { origin, assign: mocks.assign, replace: mocks.replace });
  mocks.enabled.mockReturnValue(true);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("subscription payment options", () => {
  it("automatically opens hosted Stripe only once when PayPal is unavailable", async () => {
    mocks.enabled.mockReturnValue(false);
    mocks.fetch.mockResolvedValue(Response.json({ url: stripeUrl }));
    await openPage();
    expect(screen.getByText("Sending you to checkout")).toBeDefined();
    expect(screen.queryByText(/PayPal/)).toBeNull();
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith(stripeUrl));
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    expect(mocks.fetch).toHaveBeenCalledWith("/api/stripe/checkout", expect.objectContaining({ method: "POST" }));
  });

  it.each([
    ["Card or digital wallet", "/api/stripe/checkout", stripeUrl],
    ["Continue with PayPal", "/api/paypal/checkout", "https://www.sandbox.paypal.com/webapps/billing/approval"],
  ])("waits for a click, then opens %s once and restores the choices on Back", async (label, endpoint, url) => {
    mocks.fetch.mockResolvedValue(Response.json({ url }));
    await openPage();
    expect(screen.getByText(/Apple Pay, Google Pay and Link appear when available/)).toBeDefined();
    expect(mocks.fetch).not.toHaveBeenCalled();
    const button = screen.getByRole("button", { name: label });
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(mocks.assign).toHaveBeenCalledWith(url));
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    expect(mocks.fetch).toHaveBeenCalledWith(endpoint, expect.objectContaining({
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
    }));
    fireEvent(window, new PageTransitionEvent("pagehide", { persisted: true }));
    fireEvent(window, new PageTransitionEvent("pageshow", { persisted: true }));
    expect(screen.getByRole("button", { name: label }).hasAttribute("disabled")).toBe(false);
  });

  it("requires an explicit monthly subscription confirmation after PayPal approval", async () => {
    mocks.fetch.mockResolvedValue(Response.json({ url: "/account?success=true" }));
    await openPage(confirm);
    expect(screen.getByText(/each month until you cancel/)).toBeDefined();
    expect(screen.queryByText(/Card or digital wallet/)).toBeNull();
    expect(mocks.fetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Subscribe for $9 USD/month" }));
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith(origin + "/account?success=true"));
    expect(mocks.fetch).toHaveBeenCalledWith("/api/paypal/activate", expect.objectContaining({
      method: "POST", body: JSON.stringify({ subscriptionId: confirm.subscription_id }),
    }));
  });

  it.each([
    [false, confirm],
    [true, { ...confirm, subscription_id: "I-fake/invalid" }],
    [true, { ...confirm, subscription_id: "" }],
    [true, { ...confirm, canceled: "true" }],
  ] as const)("never starts checkout on an invalid or canceled return (%s, %j)", async (enabled, params) => {
    mocks.enabled.mockReturnValue(enabled);
    await openPage(params);
    expect(screen.getByRole("link", { name: "Resume checkout" })).toBeDefined();
    expect(screen.queryByRole("button")).toBeNull();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("allows retry after a network failure, rejects unsafe redirects, and shows provider errors", async () => {
    mocks.fetch.mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce(Response.json({ url: "https://www.paypal.com.evil.test" }))
      .mockResolvedValueOnce(Response.json({ error: "Please sign in again" }, { status: 401 }));
    await openPage();
    for (const message of ["Could not start checkout", "Could not start checkout", "Please sign in again"]) {
      fireEvent.click(screen.getByRole("button", { name: "Continue with PayPal" }));
      expect((await screen.findByRole("alert")).textContent).toContain(message);
    }
    expect(mocks.assign).not.toHaveBeenCalled();
    expect(mocks.replace).not.toHaveBeenCalled();
  });
});
