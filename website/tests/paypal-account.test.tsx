// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AccountPage from "@/app/account/page";

const mocks = vi.hoisted(() => ({
  enabled: vi.fn(), fetch: vi.fn(), assign: vi.fn(), replace: vi.fn(),
  order: vi.fn(), rpc: vi.fn(), updateUser: vi.fn(),
}));
vi.mock("@/lib/paypal", () => ({ paypalEnabled: mocks.enabled }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: "reader" } } }) },
    rpc: mocks.rpc,
    from: () => ({
      select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
      single: async () => ({ data: { stripe_customer_id: "cus_reader" } }),
      order: mocks.order,
    }),
  }),
}));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({ auth: { updateUser: mocks.updateUser } }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("next/image", () => ({
  default: ({ src, alt }: React.ImgHTMLAttributes<HTMLImageElement>) => React.createElement("img", { src, alt }),
}));
vi.mock("next/link", () => ({
  default: (props: React.AnchorHTMLAttributes<HTMLAnchorElement>) => React.createElement("a", props),
}));

const current = {
  status: "active", paypal_status: "ACTIVE", paypal_subscription_id: "I-ABC123",
  current_period_end: "2099-01-01T00:00:00Z",
};
const pending = {
  status: "incomplete", paypal_status: "APPROVAL_PENDING", paypal_subscription_id: "I-PENDING",
};
const cancelled = { ...current, paypal_status: "CANCELLED", cancel_at_period_end: true };

async function openAccount(rows: object[], access = false, query: Record<string, string> = {}) {
  mocks.rpc.mockResolvedValue({ data: {
    has_access: access, source: access ? "subscription" : null, expires_at: access ? current.current_period_end : null,
  } });
  mocks.order.mockResolvedValue({ data: rows });
  render(await AccountPage({ searchParams: Promise.resolve(query) }));
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", mocks.fetch);
  vi.stubGlobal("location", { assign: mocks.assign, replace: mocks.replace });
  vi.stubEnv("VERCEL_ENV", "production");
  mocks.enabled.mockReturnValue(true);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("billing on the account page", () => {
  it("lets a reader opt in and opt out without changing billing or opening checkout", async () => {
    await openAccount([]);
    mocks.updateUser.mockResolvedValue({ error: null });
    const checkbox = screen.getByRole<HTMLInputElement>("checkbox", { name: /Email me one reminder/ });
    expect(checkbox.checked).toBe(false);
    for (const checked of [true, false]) {
      fireEvent.click(checkbox);
      await waitFor(() => expect(checkbox.disabled).toBe(false));
      expect(checkbox.checked).toBe(checked);
      expect(mocks.updateUser).toHaveBeenLastCalledWith({ data: { checkout_reminder: checked } });
    }
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("restores the previous setting if saving the reminder fails", async () => {
    await openAccount([]);
    mocks.updateUser.mockResolvedValue({ error: { message: "offline" } });
    const checkbox = screen.getByRole<HTMLInputElement>("checkbox", { name: /Email me one reminder/ });
    fireEvent.click(checkbox);
    expect((await screen.findByRole("alert")).textContent).toContain("reminder preference");
    expect(checkbox.checked).toBe(false);
    expect(screen.getByText("Subscribe Now")).toBeDefined();
  });

  it("shows active PayPal ahead of a more recent checkout and asks before canceling", async () => {
    await openAccount([pending, current], true);
    expect(screen.getByText(/Paid through/)).toBeDefined();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.getByRole("link", {name: "Manage billing on PayPal"}).getAttribute("href"))
      .toBe("https://www.paypal.com/myaccount/autopay/");
    expect(screen.queryByRole("button", { name: "Manage Billing" })).toBeNull();
    fireEvent.click(screen.getByText("Cancel renewal"));
    fireEvent.click(screen.getByText("Keep membership"));
    fireEvent.click(screen.getByText("Cancel renewal"));
    expect(mocks.fetch).not.toHaveBeenCalled();
    mocks.fetch.mockResolvedValueOnce(Response.json({ url: "/account" }));
    fireEvent.click(screen.getByText("Confirm cancellation"));
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/account"));
    expect(mocks.fetch).toHaveBeenCalledWith("/api/paypal/cancel", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ subscriptionId: current.paypal_subscription_id }), signal: expect.anything(),
    });
  });

  it("keeps the verified paid-through date during a pending billing change", async () => {
    await openAccount([current], true, {paypal: "processing"});
    expect(screen.getByText(/Paid through/).textContent).toContain(new Date(current.current_period_end).toLocaleDateString());
    expect(screen.getByRole("status").textContent).toContain("billing change is pending");
    expect(screen.queryByText("Cancel renewal")).toBeNull();
    mocks.fetch.mockResolvedValueOnce(Response.json({ url: "/account?paypal=processing" }));
    fireEvent.click(screen.getByText("Refresh PayPal status"));
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/account?paypal=processing"));
  });

  it("keeps paid-through access without offering cancellation twice", async () => {
    await openAccount([cancelled], true);
    expect(screen.getByText(/Renewal canceled/)).toBeDefined();
    expect(screen.getByText("Download on iOS")).toBeDefined();
    expect(screen.queryByText("Cancel renewal")).toBeNull();
    expect(screen.queryByText("Subscribe Now")).toBeNull();
  });

  it("offers resubscription after the last paid month ends", async () => {
    await openAccount([{ ...cancelled, current_period_end: "2020-05-12T00:00:00Z" }]);
    expect(screen.getByText(/Ended · PayPal/)).toBeDefined();
    expect(screen.getByText("Subscribe Now").getAttribute("href")).toBe("/subscribe");
  });

  it.each(["active", "past_due", "paused", "unpaid"])("shows Stripe %s before a pending PayPal attempt", async status => {
    await openAccount([pending, { stripe_subscription_id: "sub_reader", status }], status === "active");
    expect(screen.getByText(/· Stripe/)).toBeDefined();
    expect(screen.queryByText("Subscribe Now")).toBeNull();
    mocks.fetch.mockResolvedValueOnce(Response.json({ url: "https://billing.stripe.com/session" }));
    fireEvent.click(screen.getByText("Manage Billing"));
    await waitFor(() => expect(mocks.assign).toHaveBeenCalledWith("https://billing.stripe.com/session"));
  });

  it.each([["ACTIVE", "past_due"], ["SUSPENDED", "paused"], ["ACTIVATING", "incomplete"]])
    ("does not start another checkout while PayPal is %s", async (paypal_status, status) => {
      await openAccount([{ ...pending, paypal_status, status }]);
      expect(screen.queryByText("Subscribe Now")).toBeNull();
      expect(screen.getByText("Manage billing on PayPal")).toBeDefined();
      expect(!!screen.queryByText("Cancel renewal")).toBe(paypal_status !== "ACTIVATING");
    });

  it("offers manual refresh while payment is pending and handles connection errors", async () => {
    await openAccount([{ ...pending, paypal_status: "ACTIVE" }], false, {paypal: "processing"});
    expect(screen.getByRole("status").textContent).toContain("checking your PayPal payment");
    expect(screen.queryByText("Download on iOS")).toBeNull();
    expect(mocks.fetch).not.toHaveBeenCalled();
    mocks.fetch.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(Response.json({url: "/account"}));
    fireEvent.click(screen.getByText("Refresh PayPal status"));
    expect((await screen.findByRole("alert")).textContent).toContain("Refresh the page");
    fireEvent.click(screen.getByText("Refresh PayPal status"));
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/account"));
    expect(mocks.fetch).toHaveBeenCalledWith("/api/paypal/refresh", expect.objectContaining({
      method: "POST", body: JSON.stringify({ subscriptionId: pending.paypal_subscription_id }),
    }));
  });

  it("links an approved subscription to explicit confirmation", async () => {
    await openAccount([{ ...pending, paypal_status: "APPROVED" }]);
    expect(screen.getByText("Confirm PayPal subscription").getAttribute("href"))
      .toBe("/subscribe?paypal=confirm&subscription_id=I-PENDING");
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("hides an unavailable confirmation action", async () => {
    mocks.enabled.mockReturnValue(false);
    await openAccount([{ ...pending, paypal_status: "APPROVED" }]);
    expect(screen.queryByText("Confirm PayPal subscription")).toBeNull();
    expect(screen.getByText("Subscribe Now").getAttribute("href")).toBe("/subscribe");
  });

  it("keeps the PayPal management link when server actions are unavailable", async () => {
    mocks.enabled.mockReturnValue(false);
    await openAccount([current], true);
    expect(screen.getByText("Manage billing on PayPal")).toBeDefined();
    expect(screen.queryByText("Cancel renewal")).toBeNull();
    expect(screen.queryByText("Refresh PayPal status")).toBeNull();
  });
});
