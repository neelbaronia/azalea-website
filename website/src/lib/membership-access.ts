import type { SupabaseClient } from "@supabase/supabase-js";

export type MembershipAccess = {
  has_access: boolean;
  source: "grandfathered" | "subscription" | null;
  expires_at: string | null;
};

export class MembershipAccessError extends Error {
  constructor(message = "Membership access could not be verified") {
    super(message);
    this.name = "MembershipAccessError";
  }
}

// Use the signed-in user's client: this RPC is deliberately current-user scoped.
export async function getMembershipAccess(
  client: Pick<SupabaseClient, "rpc">,
  now = Date.now(),
): Promise<MembershipAccess> {
  const { data, error } = await client.rpc("get_membership_access");
  if (error || !data || typeof data !== "object" || Array.isArray(data)) {
    throw new MembershipAccessError();
  }

  const { has_access, source, expires_at } = data;
  if (
    typeof has_access !== "boolean" ||
    ![null, "grandfathered", "subscription"].includes(source) ||
    (has_access ? source === null : source !== null) ||
    (!has_access && expires_at !== null) ||
    (expires_at !== null &&
      (typeof expires_at !== "string" ||
        !Number.isFinite(Date.parse(expires_at)) ||
        Date.parse(expires_at) <= now))
  ) {
    throw new MembershipAccessError("Invalid membership access response");
  }

  return { has_access, source, expires_at };
}
