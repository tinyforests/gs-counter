-- Settle access: steward sign-in, no expiry date.
--
-- The soft-launch policies were time-bounded and had been extended five times;
-- the last extension lapsed at 00:00 Monday 9 November 2026 Melbourne, which
-- takes the counter down silently — the page still loads, every read and write
-- is refused. This removes those policies and puts permanent steward-based ones
-- in their place, so there is no date left to expire.
--
-- Apply in the Supabase SQL Editor. Idempotent: safe to run twice, and safe
-- whether or not the launch policies are still present.
begin;

-- 1. Drop the expiring launch policies.
drop policy if exists items_launch_access        on public.items;
drop policy if exists sales_launch_access        on public.sales;
drop policy if exists movements_launch_access    on public.movements;
drop policy if exists customers_launch_access    on public.customers;
drop policy if exists daily_history_launch_read  on public.daily_history;

-- Open-mode policies from the original schema, if they were ever applied.
do $$
declare t text;
begin
  foreach t in array array['items','sales','movements','customers','daily_history'] loop
    execute format('drop policy if exists %I_open_read  on public.%I', t, t);
    execute format('drop policy if exists %I_open_write on public.%I', t, t);
  end loop;
end $$;

-- 2. Make sure the allow-list check exists and reads the signed-in email.
create or replace function public.is_steward() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.stewards s
    where s.email = lower(coalesce(auth.jwt() ->> 'email', ''))
  );
$$;

-- 3. Permanent steward policies. No date, nothing to extend.
alter table public.items         enable row level security;
alter table public.sales         enable row level security;
alter table public.movements     enable row level security;
alter table public.customers     enable row level security;
alter table public.daily_history enable row level security;
alter table public.stewards      enable row level security;

drop policy if exists stewards_read on public.stewards;
create policy stewards_read on public.stewards
  for select to authenticated using (public.is_steward());

do $$
declare t text;
begin
  -- daily_history stays read-only: it is imported history, not something the
  -- counter writes, so nothing should be able to edit it from the page.
  foreach t in array array['items','sales','movements','customers'] loop
    execute format('drop policy if exists %I_read  on public.%I', t, t);
    execute format('drop policy if exists %I_write on public.%I', t, t);
    execute format('create policy %I_read on public.%I for select to authenticated using (public.is_steward())', t, t);
    execute format('create policy %I_write on public.%I for all to authenticated using (public.is_steward()) with check (public.is_steward())', t, t);
  end loop;
end $$;

drop policy if exists daily_history_read on public.daily_history;
create policy daily_history_read on public.daily_history
  for select to authenticated using (public.is_steward());

commit;

-- 4. Who can get in. Add a row per steward; remove one to revoke access.
insert into public.stewards (email, name, role) values
  ('tyson@gardenerandson.com',       'Tyson',       'admin'),
  ('natasha@gardenerandson.com',     'Natasha',     'admin'),
  ('hello@gardenerandson.com',       'Studio',      'steward'),
  ('michele@gardenerandson.com',     'Michele',     'steward'),
  ('montalbert@gardenerandson.com',  'Mont Albert', 'steward')
on conflict (email) do nothing;

-- Tyson and Natasha are admins; the rest are stewards. Applied to the live
-- database on 3 Dec 2026, so this file is a record, not pending work.
-- To promote one:
--   update public.stewards set role = 'admin' where email = 'hello@gardenerandson.com';
-- To revoke access later, delete the row; it takes effect on their next request
-- (an existing session's token stays valid until it expires, about an hour).

-- Check it worked: every policy below should name is_steward and no timestamp.
-- select tablename, policyname, qual from pg_policies
-- where schemaname = 'public' order by tablename, policyname;
