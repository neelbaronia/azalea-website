import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import Link from "next/link";
import { getMembershipAccess } from "@/lib/membership-access";
import SubscribeButton from "./subscribe-button";

export default async function SubscribePage({
  searchParams,
}: {
  searchParams?: Promise<{ canceled?: string }>;
}) {
  const params = await searchParams;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  let hasAccess: boolean;
  try {
    hasAccess = (await getMembershipAccess(supabase)).has_access;
  } catch (error) {
    console.error("Error verifying membership before checkout:", error);
    return <AccessUnavailable />;
  }

  if (hasAccess) redirect("/account");

  // Stripe's Back button must not restart checkout until the reader chooses to.
  if (params?.canceled === "true") {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#fbfbfb] px-5">
        <div className="w-full max-w-sm text-center font-[family-name:var(--font-geist-sans)]">
          <h1 className="mb-3 text-3xl font-bold">Your account is saved</h1>
          <p className="mb-7 text-gray-600">
            You left checkout before finishing payment. You can continue now or
            sign in later to start your membership.
          </p>
          <Link
            href="/subscribe"
            className="block rounded-xl bg-[#1f6b4e] px-5 py-4 font-semibold text-white hover:bg-[#184f3a]"
          >
            Resume checkout
          </Link>
          <Link href="/account" className="mt-3 inline-block p-3 font-medium underline">
            Return to account
          </Link>
        </div>
      </main>
    );
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#fbfbfb] px-4">
      <div className="w-full max-w-sm text-center">
        <div className="mx-auto mb-6 h-10 w-10 animate-pulse rounded-full bg-[#e8f3ee]" />
        <h1 className="mb-2 font-[family-name:var(--font-geist-sans)] text-3xl font-bold">
          Sending you to checkout
        </h1>
        <p className="mb-8 font-[family-name:var(--font-geist-sans)] text-gray-500">
          Stripe will handle payment securely. If you are not redirected, use the button below.
        </p>
        <SubscribeButton />
      </div>
    </div>
  );
}

function AccessUnavailable() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-[#fbfbfb] px-4">
      <div className="w-full max-w-sm text-center">
        <h1 className="mb-2 text-2xl font-bold">Unable to check membership</h1>
        <p className="mb-6 text-gray-500">
          We could not confirm your existing access. Please try again before starting a subscription.
        </p>
        <Link href="/account" className="font-semibold underline">Return to account</Link>
      </div>
    </div>
  );
}
