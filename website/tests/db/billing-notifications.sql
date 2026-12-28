-- PGlite only. No network, billing account, actual mail or production secrets.
begin;
create schema vault;
create schema net;
create table vault.decrypted_secrets (name text, decrypted_secret text, created_at timestamptz);
insert into vault.decrypted_secrets values ('resend_api_key', 'fixture', now());
create table net._http_response (id bigint, status_code int);
create table net.http_request_queue (
  id bigint generated always as identity, event_key text, mail jsonb
);
create function net.http_post(url text, headers jsonb, body jsonb, timeout_milliseconds int)
returns bigint language plpgsql as $$
declare n bigint;
begin
  if url <> 'https://api.resend.com/emails' or headers->>'Idempotency-Key' is null then
    raise exception 'Incorrect Resend request';
  end if;
  insert into net.http_request_queue(event_key, mail) values(headers->>'Idempotency-Key', body) returning id into n;
  return n;
end;
$$;
alter table auth.users add column email_confirmed_at timestamptz,
  add column email_change text, add column email_change_sent_at timestamptz,
  add column deleted_at timestamptz, add column banned_until timestamptz;
insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values
  ('00000000-0000-0000-0000-000000000001', 'reader@example.invalid', now() - interval '3 days', '{"checkout_reminder":true}');
update public.profiles set stripe_customer_id='cus_reader';
create function pg_temp.attempt(kind text default 'reminder', letter text default 'a', age interval default '2 hours',
    user_id uuid default '00000000-0000-0000-0000-000000000001', code text default null)
  returns text language sql as $$
    select public.notify_billing_event(kind,'cus_reader',user_id,repeat(letter,64),now()-age,code);
$$;

do $$
declare client text;
begin
  foreach client in array array['anon','authenticated'] loop
    if has_function_privilege(client,'public.notify_billing_event(text,text,uuid,text,timestamptz,text)','execute')
      or has_table_privilege(client,'public.billing_notification_log','select,insert,update,delete')
      or has_table_privilege(client,'public.billing_notification_config','select,insert,update,delete')
    then raise exception 'Public notification privileges'; end if;
  end loop;
  if not has_function_privilege('service_role','public.notify_billing_event(text,text,uuid,text,timestamptz,text)','execute')
    then raise exception 'Service role needs RPC access'; end if;
  if pg_temp.attempt() <> 'skipped' then raise exception 'Not permitted to backfill'; end if;
end;
$$;
update public.billing_notification_config set enabled_at=now()-interval '5 days';
\ir ../../supabase/migrations/20261228000000_billing_notifications.sql

do $$
declare
  uid uuid := '00000000-0000-0000-0000-000000000001';
  s public.subscription_status;
  test_metadata jsonb;
  mail_body jsonb;
  reminder_key text;
  result text;
begin
  if (select enabled_at from public.billing_notification_config) <> now()-interval '5 days'
    then raise exception 'Reapply modified activation'; end if;
  if pg_temp.attempt(age=>'59 minutes') <> 'skipped' or pg_temp.attempt(age=>'24 hours') <> 'skipped'
    or pg_temp.attempt(letter=>'g') <> 'skipped' or pg_temp.attempt(user_id=>null) <> 'skipped'
    or pg_temp.attempt(user_id=>gen_random_uuid()) <> 'skipped' or pg_temp.attempt(code=>'extra') <> 'skipped'
    or pg_temp.attempt('failed', code=>'private data') <> 'skipped'
    or pg_temp.attempt('abandoned', age=>'-1 minute') <> 'skipped'
    or pg_temp.attempt('unsupported') <> 'skipped' then raise exception 'Invalid arguments accepted'; end if;
  foreach test_metadata in array array['{}'::jsonb,'{"checkout_reminder":"true"}','{"checkout_reminder":false}'] loop
    update auth.users set raw_user_meta_data=test_metadata;
    if pg_temp.attempt() <> 'skipped' then raise exception 'Strict opt-in required'; end if;
  end loop;
  update auth.users set raw_user_meta_data='{"checkout_reminder":true}', email_confirmed_at=null;
  if pg_temp.attempt() <> 'skipped' then raise exception 'Unverified'; end if;
  update auth.users set email_confirmed_at=now()-interval '1 day', email_change='new@example.invalid';
  if pg_temp.attempt() <> 'skipped' then raise exception 'Pending email change'; end if;
  update auth.users set email_change='', email_change_sent_at=now();
  if pg_temp.attempt() <> 'skipped' then raise exception 'Recent email change'; end if;
  update auth.users set email_change_sent_at=null, banned_until=now()+interval '1 hour';
  if pg_temp.attempt() <> 'skipped' then raise exception 'Banned'; end if;
  update auth.users set banned_until=null, deleted_at=now();
  if pg_temp.attempt() <> 'skipped' then raise exception 'Deleted'; end if;
  update auth.users set deleted_at=null;
  insert into public.access_entitlements(user_id, grant_type, cutoff_at, grant_batch)
    values(uid, 'grandfathered', now(), 'test');
  if pg_temp.attempt() <> 'skipped' or pg_temp.attempt('abandoned') <> 'skipped'
    then raise exception 'Grandfathered'; end if;
  update public.access_entitlements set revoked_at=now();
  foreach s in array array['active','trialing','unpaid','paused','past_due','incomplete']::public.subscription_status[] loop
    insert into public.subscriptions(user_id, stripe_subscription_id, status) values(uid,'sub_test',s);
    if pg_temp.attempt() <> 'skipped' or pg_temp.attempt('abandoned') <> 'skipped'
      then raise exception 'Ineligible status %',s; end if;
    delete from public.subscriptions;
  end loop;
  if exists(select 1 from net.http_request_queue) then raise exception 'Unexpected emails'; end if;

  if pg_temp.attempt() <> 'queued' then raise exception 'Missing reminder'; end if;
  select mail,event_key into strict mail_body,reminder_key from net.http_request_queue;
  if mail_body->'to'->>0 <> 'reader@example.invalid' or mail_body->>'text' not like '%https://www.azalea-labs.com/subscribe%'
    or mail_body->>'reply_to' <> 'neel@azalea-labs.com' then raise exception 'Reminder routing'; end if;
  if pg_temp.attempt() <> 'duplicate' or pg_temp.attempt(letter=>'b') <> 'skipped'
    then raise exception 'Duplicate session / user'; end if;
  update public.billing_notification_log set queued_at=now()-interval '15 minutes';
  if pg_temp.attempt() <> 'duplicate' then raise exception 'Still in pg_net queue'; end if;
  delete from net.http_request_queue;
  if pg_temp.attempt() <> 'queued' then raise exception 'Retry lost response'; end if;
  insert into net._http_response select id,503 from net.http_request_queue;
  delete from net.http_request_queue;
  if pg_temp.attempt() <> 'queued' then raise exception 'Retry temporary failure'; end if;
  if (select event_key from net.http_request_queue) <> reminder_key then raise exception 'Retry key changed'; end if;
  insert into net._http_response select id,200 from net.http_request_queue;
  delete from net.http_request_queue;
  if pg_temp.attempt() <> 'duplicate' then raise exception 'Re-sent accepted reminder'; end if;
  delete from net._http_response;
  if (select state from public.billing_notification_log) <> 'accepted'
    or pg_temp.attempt() <> 'duplicate' then raise exception 'Lost acceptance'; end if;

  if pg_temp.attempt('abandoned',age=>'25 hours') <> 'queued' then raise exception 'Missing alert'; end if;
  if (select mail->>'subject' from net.http_request_queue) not like '[CHECKOUT ABANDONED]%'
    then raise exception 'Abandonment mislabeled'; end if;
  insert into net._http_response select id,422 from net.http_request_queue;
  delete from net.http_request_queue;
  if pg_temp.attempt('abandoned',age=>'25 hours') <> 'duplicate' then raise exception 'Retried rejection'; end if;
  if (select state from public.billing_notification_log where kind='abandoned') <> 'rejected' then raise exception 'Missing rejection'; end if;

  insert into public.subscriptions(user_id,stripe_subscription_id,status) values(uid,'sub_test','active');
  if pg_temp.attempt('failed',user_id=>null,code=>'card_declined') <> 'queued'
    then raise exception 'Renewal failure missing'; end if;
  select mail into strict mail_body from net.http_request_queue;
  if mail_body->'to'->>0 <> 'neel@azalea-labs.com' or mail_body->>'subject' not like '[PAYMENT FAILED]%'
    or mail_body->>'text' not like '%card_declined%' then raise exception 'Failure routing'; end if;
  delete from public.subscriptions;
  if pg_temp.attempt('abandoned','b','25 hours') <> 'skipped' then raise exception 'Failed vs abandoned'; end if;
  delete from net.http_request_queue;
  update public.billing_notification_log set first_queued_at=now()-interval '25 hours',queued_at=now()-interval '24 hours'
    where kind='failed';
  if pg_temp.attempt('failed',user_id=>null,code=>'card_declined') <> 'duplicate'
    then raise exception 'Unsafe resend outside deduplication window'; end if;

  delete from vault.decrypted_secrets;
  begin
    result := pg_temp.attempt('failed','c',code=>'card_declined');
    raise exception 'Missing API key was not detected' using errcode='22000';
  exception when raise_exception then
    if sqlerrm <> 'Missing billing mail configuration' then raise; end if;
  end;
  if exists (select 1 from public.billing_notification_log where event_key=repeat('c',64))
    then raise exception 'Enqueue failure must not claim the event'; end if;
end;
$$;
rollback;
