-- Sign-in by 6-digit code, alongside the link.
--
-- Why: a magic link only works once, and on whichever device taps it first.
-- On 15 Dec a link opened on a phone signed the phone in, and the studio iPad
-- then got "link invalid or expired". A typed code doesn't care which device
-- the email is read on.
--
-- The Send Email hook now also queues Supabase's one-time code
-- (email_data.token). It is held under the same rules as token_hash: only the
-- newest pending job per email/action keeps it, and it is cleared when the job
-- is sent, superseded or expired. counter_claim_mail returns it as a sixth
-- column; an Apps Script that predates this ignores the extra column, so this
-- migration is safe to apply before the script is updated.
--
-- Applied 15 Dec 2026 via the Supabase MCP.
begin;

alter table counter_mail.outbox add column if not exists code text;

create or replace function public.counter_send_email(event jsonb) returns jsonb
language plpgsql security definer set search_path = pg_catalog as $$
declare
  recipient text := lower(event #>> '{user,email}');
  action_type text := event #>> '{email_data,email_action_type}';
  auth_hash text := event #>> '{email_data,token_hash}';
  auth_code text := event #>> '{email_data,token}';
begin
  if not exists (select 1 from public.stewards s where s.email = recipient) then
    return jsonb_build_object('error', jsonb_build_object('http_code',403,'message','This email is not on the counter steward list.'));
  end if;
  if action_type is null or action_type not in ('signup','magiclink','recovery','invite') then
    return jsonb_build_object('error', jsonb_build_object('http_code',400,'message','This email action is not supported by the counter mailer.'));
  end if;
  if auth_hash is null or auth_hash !~ '^[a-fA-F0-9]+$' then
    return jsonb_build_object('error', jsonb_build_object('http_code',400,'message','Missing sign-in token.'));
  end if;
  if auth_code is not null and auth_code !~ '^[0-9]{6,10}$' then
    auth_code := null;  -- never queue anything odd; the link still works
  end if;
  if not exists (select 1 from counter_mail.config) then
    return jsonb_build_object('error', jsonb_build_object('http_code',503,'message','The counter email sender is not configured yet.'));
  end if;
  -- Keep only the newest unsent link for each account and action.
  update counter_mail.outbox set state='superseded', token_hash=null, code=null, lease=null
    where email=recipient and action=action_type and state='pending';
  insert into counter_mail.outbox(email,action,token_hash,code) values(recipient,action_type,auth_hash,auth_code);
  return '{}'::jsonb;
end $$;
revoke all on function public.counter_send_email(jsonb) from public, anon, authenticated;
grant execute on function public.counter_send_email(jsonb) to supabase_auth_admin;

-- Return type changes, so drop and recreate.
drop function if exists public.counter_claim_mail(text,integer);
create function public.counter_claim_mail(p_mailer_token text, p_limit integer default 10)
returns table(id uuid, lease uuid, email text, action text, token_hash text, code text)
language plpgsql security definer set search_path = pg_catalog as $$
begin
  perform counter_mail.check_token(p_mailer_token);
  update counter_mail.outbox q set state='expired', token_hash=null, code=null, lease=null
    where q.state='pending' and (q.expires_at <= now() or q.attempts >= 5);
  return query with batch as (
    select q.id from counter_mail.outbox q where q.state='pending'
      and q.next_attempt_at <= now() and (q.leased_until is null or q.leased_until < now())
      and exists(select 1 from public.stewards s where s.email=q.email)
      order by q.created_at limit greatest(0,least(coalesce(p_limit,10),10)) for update skip locked
  ) update counter_mail.outbox q set lease=gen_random_uuid(), leased_until=now()+interval '2 minutes', attempts=q.attempts+1
    from batch where q.id=batch.id returning q.id,q.lease,q.email,q.action,q.token_hash,q.code;
end $$;
revoke all on function public.counter_claim_mail(text,integer) from public, anon, authenticated;
grant execute on function public.counter_claim_mail(text,integer) to anon;

create or replace function public.counter_finish_mail(p_mailer_token text,p_id uuid,p_lease uuid,p_sent boolean)
returns boolean language plpgsql security definer set search_path = pg_catalog as $$
declare affected integer;
begin
  perform counter_mail.check_token(p_mailer_token);
  update counter_mail.outbox q set
    state=case when p_sent then 'sent' else 'pending' end,
    token_hash=case when p_sent then null else q.token_hash end,
    code=case when p_sent then null else q.code end,
    sent_at=case when p_sent then now() else null end,
    lease=null, leased_until=null, next_attempt_at=now()+interval '1 minute'
    where q.id=p_id and q.lease=p_lease and q.state='pending';
  get diagnostics affected = row_count;
  return affected=1;
end $$;
revoke all on function public.counter_finish_mail(text,uuid,uuid,boolean) from public, anon, authenticated;
grant execute on function public.counter_finish_mail(text,uuid,uuid,boolean) to anon;

commit;
