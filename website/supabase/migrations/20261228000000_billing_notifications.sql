-- Supabase Vault + pg_net are already used by the signup notifications.
-- Rollout begins here, never at the beginning of a cron lookback window.
create table if not exists public.billing_notification_config (
  singleton boolean primary key default true check (singleton),
  enabled_at timestamptz not null default now()
);
insert into public.billing_notification_config (singleton) values (true)
  on conflict (singleton) do nothing;

-- Keys are hashes of Stripe object/event IDs. Don't persist email, mail body,
-- payment details, Stripe checkout links or credentials here.
create table if not exists public.billing_notification_log (
  kind text not null check (kind in ('reminder','abandoned','failed')),
  event_key text not null check (event_key ~ '^[0-9a-f]{64}$'),
  user_id uuid not null references public.profiles(id) on delete cascade,
  occurred_at timestamptz not null,
  first_queued_at timestamptz not null default now(),
  queued_at timestamptz not null default now(),
  attempts integer not null default 1,
  request_id bigint not null,
  http_status integer,
  state text not null default 'pending' check (state in ('pending','accepted','rejected','unknown')),
  primary key (kind, event_key)
);
create index if not exists billing_notification_reader_idx
  on public.billing_notification_log (user_id, kind, queued_at);
alter table public.billing_notification_config enable row level security;
alter table public.billing_notification_log enable row level security;
revoke all on public.billing_notification_log, public.billing_notification_config
  from public, anon, authenticated, service_role;
grant select on public.billing_notification_log, public.billing_notification_config to service_role;

create or replace function public.notify_billing_event(
  p_kind text, p_customer text, p_user uuid, p_key text,
  p_occurred_at timestamptz, p_code text
) returns text language plpgsql security definer set search_path = '' as $$
declare
  reader record;
  previous public.billing_notification_log%rowtype;
  response_status integer;
  api_key text;
  mail jsonb;
  request_id_new bigint;
  failure boolean := p_kind = 'failed';
begin
  if p_kind is null or p_kind not in ('reminder','abandoned','failed')
    or coalesce(p_customer,'') !~ '^cus_[A-Za-z0-9]+$'
    or coalesce(p_key,'') !~ '^[a-f0-9]{64}$'
    or (failure and coalesce(p_code,'') !~ '^[a-z0-9_]{1,80}$')
    or (not failure and (p_user is null or p_code is not null))
    or p_occurred_at is null or p_occurred_at > now()
    or not exists (select 1 from public.billing_notification_config where enabled_at <= p_occurred_at)
  then return 'skipped'; end if;

  -- Serialize reminders even across two different Checkout sessions. Re-read
  -- account eligibility here, after Stripe has been checked by the worker.
  select u.id, u.email, u.email_confirmed_at, u.email_change, u.email_change_sent_at,
         u.raw_user_meta_data, u.deleted_at, u.banned_until into reader
    from public.profiles p join auth.users u on u.id = p.id
   where p.stripe_customer_id = p_customer and (p_user is null or p_user = p.id)
   for update of p;
  if not found then return 'skipped'; end if;

  select * into previous from public.billing_notification_log
   where kind = p_kind and event_key = p_key for update;
  if found then
    if previous.user_id <> reader.id or previous.occurred_at <> p_occurred_at
       or previous.state <> 'pending' then return 'duplicate'; end if;

    -- pg_net runs after commit. Persist acceptance before its short-lived
    -- responses expire. Never treat a queued request as proof of delivery.
    select status_code into response_status
      from net._http_response where id = previous.request_id;
    if found then
      if response_status between 200 and 299
          or (response_status between 400 and 499 and response_status not in (408,409,429))
      then
        update public.billing_notification_log
           set state = case when response_status < 300 then 'accepted' else 'rejected' end,
               http_status = response_status
         where kind = p_kind and event_key = p_key;
        return 'duplicate';
      end if;
    elsif previous.queued_at > now() - interval '10 minutes'
       or exists (select 1 from net.http_request_queue where id = previous.request_id)
    then return 'duplicate'; end if;

    -- Lost responses are only safe to replay within Resend's 24-hour window.
    if previous.first_queued_at <= now() - interval '23 hours' or previous.attempts >= 8 then
      update public.billing_notification_log set state = 'unknown', http_status = response_status
       where kind = p_kind and event_key = p_key;
      return 'duplicate';
    end if;
  end if;

  if reader.deleted_at is not null or reader.banned_until > now()
     or nullif(btrim(reader.email), '') is null then return 'skipped'; end if;
  if not failure and (
    exists (select 1 from public.subscriptions where user_id = reader.id
      and status in ('active', 'trialing', 'past_due', 'unpaid', 'paused', 'incomplete'))
    or exists (select 1 from public.access_entitlements where user_id = reader.id
      and revoked_at is null and (expires_at is null or expires_at > now()))
    or exists (select 1 from public.billing_notification_log where user_id = reader.id
      and kind = 'failed' and occurred_at >= p_occurred_at)
  ) then return 'skipped'; end if;

  if p_kind = 'reminder' then
    if p_occurred_at > now() - interval '1 hour' or p_occurred_at <= now() - interval '24 hours'
      or (reader.raw_user_meta_data -> 'checkout_reminder') is distinct from 'true'::jsonb
      or reader.email_confirmed_at is null or reader.email_confirmed_at > p_occurred_at
      or nullif(reader.email_change, '') is not null or reader.email_change_sent_at >= p_occurred_at
      or exists (select 1 from public.billing_notification_log where user_id = reader.id
        and kind = 'reminder' and event_key <> p_key and queued_at > now() - interval '24 hours')
    then return 'skipped'; end if;
    mail := jsonb_build_object(
      'from', 'Azalea Audio <signups@mail.azalea-labs.com>',
      'reply_to', 'neel@azalea-labs.com',
      'to', jsonb_build_array(reader.email),
      'subject', 'Pick up where you left off with Azalea Audio',
      'text', concat_ws(E'\n',
        'You asked for a reminder about your Azalea Audio checkout.', '',
        'To continue, sign in with the same email address here.',
        'https://www.azalea-labs.com/subscribe', '',
        'If you’ve already finished or changed your mind, you can ignore this email.',
        'If you need help, just reply to this message.', '', 'Neel at Azalea')
    );
  else
    mail := jsonb_build_object(
      'from', 'Azalea Signups <signups@mail.azalea-labs.com>',
      'to', jsonb_build_array('neel@azalea-labs.com'),
      'subject', case when failure then '[PAYMENT FAILED] Azalea membership'
                      else '[CHECKOUT ABANDONED] Azalea membership' end,
      'text', concat_ws(E'\n',
        case when failure then 'Stripe reported a failed membership payment.'
             else 'The Stripe checkout expired without a completed membership.' end, '',
        'Account email — ' || reader.email,
        case when failure then 'Stripe code — ' || p_code end,
        (case when failure then 'Failure time' else 'Checkout started' end)
          || ' — ' || to_char(p_occurred_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS') || ' UTC',
        'https://dashboard.stripe.com/customers/' || p_customer)
    );
  end if;

  select decrypted_secret into api_key from vault.decrypted_secrets
   where name = 'resend_api_key' order by created_at desc limit 1;
  if nullif(btrim(api_key), '') is null then raise exception 'Missing billing mail configuration'; end if;
  -- Let enqueue errors roll back the transaction and reach the scheduled job.
  request_id_new := net.http_post(
    url := 'https://api.resend.com/emails',
    headers := jsonb_build_object(
      'Content-Type', 'application/json', 'Authorization', 'Bearer ' || api_key,
      'Idempotency-Key', 'azalea/' || p_kind || '/' || p_key),
    body := mail, timeout_milliseconds := 10000
  );
  insert into public.billing_notification_log as l (kind, event_key, user_id, occurred_at, request_id)
    values (p_kind, p_key, reader.id, p_occurred_at, request_id_new)
    on conflict (kind, event_key) do update set
      queued_at = now(), request_id = excluded.request_id, attempts = l.attempts + 1,
      http_status = response_status;
  return 'queued';
end;
$$;
revoke all on function public.notify_billing_event(text,text,uuid,text,timestamptz,text)
  from public, anon, authenticated;
grant execute on function public.notify_billing_event(text,text,uuid,text,timestamptz,text)
  to service_role;
