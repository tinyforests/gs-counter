-- One current EX-GST cost per item. Never copy costs into steward-readable sales.
-- Apply only after review; no data values or supplier costs are seeded here.
begin;

create or replace function public.is_admin() returns boolean
language sql stable security invoker set search_path = '' as $$
  select auth.uid() is not null and exists (
    select 1 from public.stewards s
    where s.email = lower(coalesce(auth.jwt() ->> 'email', ''))
      and s.role = 'admin'
  );
$$;
revoke all on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated;

create table if not exists public.item_costs (
  id uuid primary key references public.items(id),
  unit_cost numeric(10,2) not null check (unit_cost >= 0 and unit_cost <> 'NaN'::numeric),
  updated_ms bigint,
  updated_by text
);
alter table public.item_costs enable row level security;
revoke all on public.item_costs from public, anon, authenticated;
grant select, insert, update on public.item_costs to authenticated;

drop policy if exists item_costs_admin_read on public.item_costs;
create policy item_costs_admin_read on public.item_costs
  for select to authenticated using ((select public.is_admin()));
drop policy if exists item_costs_admin_insert on public.item_costs;
create policy item_costs_admin_insert on public.item_costs
  for insert to authenticated with check ((select public.is_admin()));
drop policy if exists item_costs_admin_update on public.item_costs;
create policy item_costs_admin_update on public.item_costs
  for update to authenticated using ((select public.is_admin()))
  with check ((select public.is_admin()));

do $$
begin
  alter publication supabase_realtime add table public.item_costs;
exception when duplicate_object then null;
end $$;

commit;
