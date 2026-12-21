-- Both providers publish to the same membership RPC. Preserve Stripe's existing
-- unique key for webhook retries and give PayPal its own unique key.
alter table public.subscriptions
  alter column stripe_subscription_id drop not null,
  add column paypal_subscription_id text unique,
  add column paypal_plan_id text,
  add column paypal_status text,
  add constraint subscriptions_one_provider check (
    (stripe_subscription_id is not null and paypal_subscription_id is null
      and paypal_plan_id is null and paypal_status is null)
    or
    (stripe_subscription_id is null and stripe_price_id is null
      and nullif(btrim(paypal_subscription_id), '') is not null
      and nullif(btrim(paypal_plan_id), '') is not null
      and nullif(btrim(paypal_status), '') is not null)
  ),
  -- Cancelled PayPal memberships may stay active only through a paid period.
  add constraint subscriptions_paypal_paid_period check (
    paypal_subscription_id is null or (
      status <> 'trialing' and (
        status <> 'active' or (current_period_end is not null and isfinite(current_period_end))
      )
    )
  );

-- A per-reader lease serializes checkouts across providers. A stalled worker
-- cannot release a successor's lease when it deletes by both user_id and token.
create table public.billing_locks (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  token uuid not null,
  expires_at timestamptz not null
);

-- Retain the provider's transaction ledger independent of reader profile deletion.
create table public.paypal_sales (
  sale_id text primary key,
  paypal_subscription_id text not null,
  paid_at timestamptz not null,
  amount_cents integer not null check (amount_cents > 0),
  reversed boolean not null default false
);
create index paypal_sales_paid_at on public.paypal_sales (paid_at) where not reversed;

alter table public.billing_locks enable row level security;
alter table public.paypal_sales enable row level security;
revoke all on table public.billing_locks, public.paypal_sales from public, anon, authenticated;
grant all on table public.billing_locks, public.paypal_sales to service_role;

create function public.claim_billing_lock(p_user_id uuid, p_token uuid)
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  insert into public.billing_locks as lock_row (user_id, token, expires_at)
    values (p_user_id, p_token, clock_timestamp() + interval '180 seconds')
    on conflict (user_id) do update
      set token = excluded.token, expires_at = excluded.expires_at
      where lock_row.expires_at <= clock_timestamp();
  return found;
end;
$$;
revoke all on function public.claim_billing_lock(uuid, uuid) from public, anon, authenticated;
grant execute on function public.claim_billing_lock(uuid, uuid) to service_role;

-- The existing signup email triggers live in the companion app migrations.
-- Change only their provider-specific labels and preserve any newer copy.
do $$
declare
  fn regprocedure;
  source text;
begin
  fn := to_regprocedure('public.notify_new_signup_email()');
  if fn is not null then
    source := pg_get_functiondef(fn);
    execute replace(source, 'if Stripe activates the subscription.', 'when the subscription is activated.');
  end if;
  fn := to_regprocedure('public.notify_paid_subscription_email()');
  if fn is not null then
    source := pg_get_functiondef(fn);
    source := replace(source, 'An Azalea signup completed Stripe payment.', 'An Azalea signup completed payment.');
    source := replace(source,
      $old$'Stripe Subscription ID: ' || new.stripe_subscription_id$old$,
      $new$'Subscription ID: ' || coalesce(new.stripe_subscription_id, new.paypal_subscription_id)$new$);
    source := replace(source,
      $old$'Stripe Price ID: ' || coalesce(new.stripe_price_id, '[unknown]')$old$,
      $new$'Price or plan: ' || coalesce(new.stripe_price_id, new.paypal_plan_id, '[unknown]')$new$);
    execute source;
  end if;
end;
$$;
