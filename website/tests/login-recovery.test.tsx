// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import LoginPage from "@/app/login/page";

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { signInWithPassword: async () => ({ error: null }) } }),
}));

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
  push.mockReset();
});

it.each([
  ["?next=/subscribe", "/subscribe"],
  ["", "/account"],
  ["?next=//untrusted.test", "/account"],
  ["?next=https://untrusted.test", "/account"],
  ["?next=%2Fsubscribe%3Fpaypal%3Dconfirm", "/account"],
])("allows only the reminder destination after login %s", async (query, expected) => {
  window.history.replaceState(null, "", "/login" + query);
  render(<LoginPage />);
  fireEvent.submit(screen.getByRole("button", { name: "Sign In" }).closest("form")!);
  await waitFor(() => expect(push).toHaveBeenCalledExactlyOnceWith(expected));
});
