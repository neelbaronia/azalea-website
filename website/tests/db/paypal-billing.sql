\set ON_ERROR_STOP on
begin;
insert into auth.users (id) values
  ('00000000-0000-0000-0000-000000000001'),
  ('00000000-0000-0000-0000-000000000002');

do $$
declare
  client text;
begin
  foreach client in array array['anon', 'authenticated'] loop
    if has_table_privilege(client, 'public.billing_locks', 'select,insert,update,delete')
      or has_table_privilege(client, 'public.paypal_sales', 'select,insert,update,delete')
      or has_function_privilege(client, 'public.claim_billing_lock(uuid,uuid)', 'execute')
    then raise exception 'Billing records and RPC must be private from %', client; end if;
  end loop;
end;
$$;

set local role service_role;
do $$
declare
  reader uuid := '00000000-0000-0000-0000-000000000001';
  first_token uuid := gen_random_uuid();
  next_token uuid := gen_random_uuid();
  invalid text;
begin
  if not public.claim_billing_lock(reader, first_token) then raise exception 'Lease refused'; end if;
  if (select expires_at from public.billing_locks where user_id = reader)
      not between clock_timestamp() + interval '179 seconds' and clock_timestamp() + interval '180 seconds'
    then raise exception 'Expected 180 second lease'; end if;
  if public.claim_billing_lock(reader, next_token) then raise exception 'Live lease stolen'; end if;
  if not public.claim_billing_lock('00000000-0000-0000-0000-000000000002', gen_random_uuid())
    then raise exception 'Another reader should be independent'; end if;
  update public.billing_locks set expires_at = now() where user_id = reader;
  if not public.claim_billing_lock(reader, next_token) then raise exception 'Expired lease not replaced'; end if;
  delete from public.billing_locks where user_id = reader and token = first_token;
  if found then raise exception 'Stale owner deleted replacement lease'; end if;
  delete from public.billing_locks where user_id = reader and token = next_token;
  if not found then raise exception 'Current owner could not release lease'; end if;

  insert into public.subscriptions (user_id, stripe_subscription_id, status)
    values (reader, 'sub_old', 'canceled');
  insert into public.subscriptions
    (user_id, paypal_subscription_id, paypal_plan_id, paypal_status, status, cancel_at_period_end, current_period_end)
    values (reader, 'I-TEST', 'P-TEST', 'CANCELLED', 'active', true, now() + interval '1 day');
  foreach invalid in array array[
    'stripe_subscription_id = ''sub_mixed''', 'stripe_price_id = ''price_mixed''',
    'paypal_subscription_id = null', 'paypal_plan_id = null', 'paypal_status = ''''',
    'status = ''trialing''', 'current_period_end = null', 'current_period_end = ''infinity'''
  ] loop
    begin
      execute 'update public.subscriptions set ' || invalid || ' where paypal_subscription_id = ''I-TEST''';
      raise exception 'Invalid subscription accepted: %', invalid;
    exception when check_violation then null; end;
  end loop;
  begin
    insert into public.subscriptions (user_id, paypal_subscription_id, paypal_plan_id, paypal_status, status)
      values (reader, 'I-TEST', 'P-TEST', 'APPROVAL_PENDING', 'incomplete');
    raise exception 'Duplicate PayPal subscription accepted';
  exception when unique_violation then null; end;
  insert into public.paypal_sales (sale_id, paypal_subscription_id, paid_at, amount_cents)
    values ('SALE-1', 'I-TEST', now(), 900);
  update public.paypal_sales set reversed = true where sale_id = 'SALE-1';
end;
$$;

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000001', true);
do $$
begin
  if public.get_membership_access() is distinct from jsonb_build_object(
    'has_access', true, 'source', 'subscription', 'expires_at', now() + interval '1 day'
  ) then raise exception 'Missing paid-through PayPal access after cancellation'; end if;
  update public.subscriptions set current_period_end = now() + interval '10 years';
  if found then raise exception 'Reader extended their own entitlement'; end if;
end;
$$;
set local role service_role;
update public.subscriptions set current_period_end = now() where paypal_subscription_id = 'I-TEST';
set local role authenticated;
do $$
begin
  if public.get_membership_access() ->> 'has_access' is distinct from 'false'
    then raise exception 'PayPal access persisted after period end'; end if;
end;
$$;

reset role;
delete from auth.users where id in ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000002');
do $$
begin
  if exists (select 1 from public.billing_locks) or exists (select 1 from public.subscriptions)
    or not exists (select 1 from public.paypal_sales where sale_id = 'SALE-1' and reversed)
    then raise exception 'Unexpected account deletion behavior'; end if;
end;
$$;
rollback;
