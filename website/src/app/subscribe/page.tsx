import Image from "next/image";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AUDIO_APP_ICON } from "@/lib/audio-branding";
import { getMembershipAccess } from "@/lib/membership-access";
import { paypalEnabled } from "@/lib/paypal";
import { createClient } from "@/lib/supabase/server";
import SubscribeButton from "./subscribe-button";

export default async function SubscribePage({
  searchParams,
}: {
  searchParams?: Promise<{ canceled?: string; paypal?: string; subscription_id?: string }>;
}) {
  const params = await searchParams;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    // A reminder opens /subscribe directly. Provider returns must never
    // automatically start another checkout after the reader signs in.
    if (params?.canceled || params?.paypal || params?.subscription_id) redirect("/login");
    redirect("/login?next=/subscribe");
  }

  let hasAccess: boolean;
  try {
    hasAccess = (await getMembershipAccess(supabase)).has_access;
  } catch (error) {
    console.error("Error verifying membership before checkout:", error);
    return <AccessUnavailable />;
  }

  if (hasAccess) redirect("/account");

  // A return from either provider must never automatically start another checkout.
  const canceled = params?.canceled === "true";
  const confirm = params?.paypal === "confirm";
  const paypal = paypalEnabled();
  const id = params?.subscription_id;
  const invalidReturn = confirm && (!paypal || typeof id !== "string" || !/^I-[A-Z0-9]{1,48}$/.test(id));
  const title = canceled ? "Your account is saved"
    : invalidReturn ? "This PayPal link is unavailable"
    : confirm ? "Confirm your membership"
    : paypal ? "Choose how to pay"
    : "Sending you to checkout";

  return (
    <main className="flex min-h-screen items-center justify-center bg-[radial-gradient(ellipse_at_top,#e8f3ee,transparent_65%),#fbfbfb] px-4 py-8 font-[family-name:var(--font-geist-sans)] text-[#201d35]">
      <section className="w-full max-w-md rounded-3xl border border-[#e1e5dd] bg-white p-6 shadow-[0_20px_64px_rgba(31,45,36,0.08)] sm:p-8">
        <div className="mb-6 flex items-center gap-3 text-lg font-bold tracking-tight">
          <Image
            src={AUDIO_APP_ICON}
            alt=""
            width={44}
            height={44}
            className="rounded-xl"
            priority
          />
          Azalea Unlimited
        </div>
        <h1 className="mb-5 text-3xl font-extrabold tracking-tight">{title}</h1>
        {canceled || invalidReturn ? (
          <>
            <p className="mb-6 text-[#525d56]">
              {canceled
                ? "You left checkout before finishing payment. You can continue now or sign in later to start your membership."
                : "Check your membership in your account, or return to checkout to choose a payment method."}
            </p>
            <Link
              href="/subscribe"
              className="block rounded-xl bg-[#1f6b4e] px-5 py-4 text-center font-semibold text-white hover:bg-[#184f3a]"
            >
              Resume checkout
            </Link>
          </>
        ) : (
          <>
            <div className="mb-6 flex flex-wrap items-baseline justify-between gap-2 rounded-2xl bg-[#e8f3ee] px-4 py-4">
              <p className="text-sm font-medium text-[#1f6b4e]">
                <span className="text-3xl font-black tracking-tight">$9</span> USD/month
              </p>
              <p className="text-sm text-[#315746]">Cancel anytime</p>
            </div>
            {confirm && (
              <p className="mb-6 text-sm leading-relaxed text-[#525d56]">
                By subscribing, you authorize a $9 USD charge through PayPal today
                and each month until you cancel.
              </p>
            )}
            <SubscribeButton
              key={confirm ? id : "checkout"}
              mode={confirm ? "confirm" : paypal ? "choose" : "automatic"}
              subscriptionId={confirm ? id : undefined}
            />
            {confirm && (
              <Link href="/subscribe" className="mt-4 block py-2 text-center text-sm font-semibold underline">
                Choose another payment method
              </Link>
            )}
          </>
        )}
        <Link href="/account" className="mt-4 block py-3 text-center text-sm font-medium text-[#525d56] underline underline-offset-4">
          Return to account
        </Link>
      </section>
    </main>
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
