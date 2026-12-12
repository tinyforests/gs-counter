-- Coordinate Counter and the public shop against the same physical stock.
-- Deploy this with the new Counter before enabling web commerce. Old clients
-- intentionally lose direct stock/sale write access and must refresh.
begin;
create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to anon, authenticated, service_role;

create table if not exists public.commerce_reservations (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null,
  item_id uuid not null references public.items(id),
  studio text not null default 'hawthorn',
  quantity numeric not null check (quantity > 0 and quantity <= 100000 and quantity = round(quantity,2)),
  status text not null default 'held' check (status in ('held','committed','released')),
  created_at timestamptz not null default now(),
  expires_at timestamptz,
  unique(order_id,item_id)
);
create index if not exists commerce_reservations_held on public.commerce_reservations(item_id,studio) where status='held';
alter table public.commerce_reservations enable row level security;
revoke all on public.commerce_reservations from public, anon, authenticated;
grant all on public.commerce_reservations to service_role;

create table if not exists private.commerce_coordinator_config (
  singleton boolean primary key default true check(singleton),
  version integer not null default 1,
  enabled boolean not null default false
);
insert into private.commerce_coordinator_config(singleton) values(true) on conflict do nothing;
revoke all on private.commerce_coordinator_config from public, anon, authenticated;
grant all on private.commerce_coordinator_config to service_role;
create or replace function private.commerce_coordinator_status() returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object('version',version,'enabled',enabled) from private.commerce_coordinator_config where singleton;
$$;
revoke all on function private.commerce_coordinator_status() from public;
grant execute on function private.commerce_coordinator_status() to anon, authenticated, service_role;
create or replace function public.commerce_coordinator_status() returns jsonb
language sql stable security invoker set search_path='' as $$ select private.commerce_coordinator_status(); $$;
revoke all on function public.commerce_coordinator_status() from public;
grant execute on function public.commerce_coordinator_status() to anon, authenticated, service_role;

-- No clock-based release: a Checkout payment can still be in flight at expiry.
create or replace function private.commerce_reserved_quantity(p_item_id uuid,p_studio text) returns numeric
language sql stable security definer set search_path='' as $$
  select coalesce(sum(quantity),0) from public.commerce_reservations where item_id=p_item_id and studio=p_studio and status='held';
$$;
revoke all on function private.commerce_reserved_quantity(uuid,text) from public, anon, authenticated;
grant execute on function private.commerce_reserved_quantity(uuid,text) to service_role;
create or replace function public.commerce_reserved_quantity(p_item_id uuid,p_studio text) returns numeric
language sql stable security invoker set search_path='' as $$ select private.commerce_reserved_quantity(p_item_id,p_studio); $$;
revoke all on function public.commerce_reserved_quantity(uuid,text) from public, anon, authenticated;
grant execute on function public.commerce_reserved_quantity(uuid,text) to service_role;

create table if not exists private.counter_operations (
  id uuid primary key, request jsonb not null, result jsonb not null,
  steward_id uuid not null, created_at timestamptz not null default now()
);
revoke all on private.counter_operations from public, anon, authenticated;
create table if not exists private.counter_checkouts (
  id uuid primary key, request jsonb not null, lines jsonb not null,
  status text not null check(status in ('held','payment_pending','committed','cancelled')),
  method text, steward_id uuid not null, created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(), reconciliation_note text
);
revoke all on private.counter_checkouts from public,anon,authenticated;
alter table public.sales add column if not exists stock_effects jsonb;
alter table public.sales add column if not exists steward_email text;

create or replace function private.counter_authorize() returns void
language plpgsql stable security invoker set search_path='' as $$
begin
  if auth.uid() is null or not public.is_steward() then
    raise exception 'Only signed-in stewards can change Counter stock' using errcode='42501';
  end if;
end $$;
revoke all on function private.counter_authorize() from public, anon;
grant execute on function private.counter_authorize() to authenticated;

create or replace function private.counter_prepare_checkout(p_sale_id uuid,p_sale jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  checkout private.counter_checkouts; l jsonb; it public.items; q numeric; price numeric;
  lines jsonb := '[]'; effects jsonb := '[]'; total numeric := 0; units numeric := 0;
  current_qty numeric; reserved numeric; result jsonb; request jsonb; ms bigint;
begin
  perform private.counter_authorize();
  if p_sale_id is null or jsonb_typeof(p_sale) is distinct from 'object' then raise exception 'Invalid sale'; end if;
  request := p_sale - array['method','note','createdAt','day','stewardId','stewardEmail','voided'];
  perform pg_advisory_xact_lock(hashtextextended(p_sale_id::text,0));
  select * into checkout from private.counter_checkouts where id=p_sale_id;
  if found then
    if checkout.request<>request then raise exception 'Checkout already reserved with different details'; end if;
    if checkout.status='cancelled' then raise exception 'This checkout was cancelled; begin a new one'; end if;
    return jsonb_build_object('id',checkout.id,'status',checkout.status,'method',checkout.method,'payload',checkout.request,'lines',checkout.lines);
  end if;
  if p_sale->>'studio' is distinct from 'hawthorn' then raise exception 'New sales must use the Auburn studio'; end if;
  if jsonb_typeof(p_sale->'lines') is distinct from 'array' or jsonb_array_length(p_sale->'lines') not between 1 and 200 then raise exception 'Invalid sale lines'; end if;
  -- UUID row ordering is shared with the web reservation coordinator.
  perform id from public.items where id in (
    select (value->>'itemId')::uuid from jsonb_array_elements(p_sale->'lines') where nullif(value->>'itemId','') is not null
  ) order by id for update;
  for l in select value from jsonb_array_elements(p_sale->'lines') loop
    q := (l->>'qty')::numeric; price := (l->>'price')::numeric;
    if q is null or q <= 0 or q > 100000 or q <> trunc(q) or price is null or price < 0 or price > 1000000 or price <> round(price,2) then raise exception 'Invalid quantity or price'; end if;
    if nullif(l->>'itemId','') is not null then
      select * into it from public.items where id=(l->>'itemId')::uuid;
      if not found or it.archived then raise exception 'An item is no longer available'; end if;
      if price <> it.price and not (coalesce((l->>'priceOverride')::boolean,false) and length(trim(coalesce(l->>'overrideReason',''))) > 0) then
        raise exception 'The price of % changed. Check the basket before recording payment.',it.name;
      end if;
      if price = it.price then price := it.price; end if;
      current_qty := (it.stock->>'hawthorn')::numeric;
      if current_qty is not null then
        reserved := private.commerce_reserved_quantity(it.id,'hawthorn');
        if current_qty-q < reserved then raise exception 'Not enough available stock for %; some may be reserved online',it.name; end if;
        insert into public.commerce_reservations(order_id,item_id,studio,quantity) values(p_sale_id,it.id,'hawthorn',q)
        on conflict(order_id,item_id) do update set quantity=public.commerce_reservations.quantity+excluded.quantity;
        effects := effects || jsonb_build_array(jsonb_build_object('itemId',it.id,'qty',q));
      end if;
      l := jsonb_build_object('itemId',it.id,'name',it.name,'price',price,'qty',q) ||
        case when it.scientific_name is null then '{}'::jsonb else jsonb_build_object('scientificName',it.scientific_name,'plantSize',it.plant_size) end ||
        case when price<>it.price then jsonb_build_object('priceOverride',true,'overrideReason',l->>'overrideReason','cataloguePrice',it.price) else '{}'::jsonb end;
    else
      if coalesce((l->>'manual')::boolean,false) is not true or length(trim(coalesce(l->>'name','')))=0 then raise exception 'Ad hoc lines must be explicitly marked manual'; end if;
      l := jsonb_build_object('itemId',null,'name',left(trim(l->>'name'),500),'price',price,'qty',q,'manual',true);
    end if;
    lines := lines || jsonb_build_array(l); total := total + round(q*price,2); units := units+q;
  end loop;
  if units <> trunc(units) then raise exception 'Counter item counts must be whole units'; end if;
  if (p_sale->>'total')::numeric is distinct from total then raise exception 'The sale total changed. Review it before recording.'; end if;
  insert into private.counter_checkouts(id,request,lines,status,steward_id) values(p_sale_id,request,lines,'held',auth.uid());
  return jsonb_build_object('id',p_sale_id,'status','held','method',null,'payload',request,'lines',lines);
end $$;

create or replace function private.counter_record_sale(p_sale_id uuid,p_sale jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  previous private.counter_operations; checkout private.counter_checkouts; own_reserved numeric; l jsonb; it public.items; q numeric; price numeric;
  lines jsonb := '[]'; effects jsonb := '[]'; total numeric := 0; units numeric := 0;
  current_qty numeric; reserved numeric; result jsonb; request jsonb; ms bigint;
begin
  perform private.counter_authorize();
  if p_sale_id is null or jsonb_typeof(p_sale) is distinct from 'object' then raise exception 'Invalid sale'; end if;
  request := jsonb_build_object('kind','sale','sale',p_sale);
  perform pg_advisory_xact_lock(hashtextextended(p_sale_id::text,0));
  select * into previous from private.counter_operations where id=p_sale_id;
  if found then
    if previous.request <> request then raise exception 'This sale ID was already used for different details'; end if;
    return previous.result;
  end if;
  if exists(select 1 from public.sales where id=p_sale_id) then raise exception 'Sale already exists'; end if;
  select * into checkout from private.counter_checkouts where id=p_sale_id;
  if not found then raise exception 'Reserve the basket before taking payment'; end if;
  if checkout.status<>'payment_pending' then raise exception 'Start or reconcile the payment before recording'; end if;
  if checkout.request is distinct from (p_sale - array['method','note','createdAt','day','stewardId','stewardEmail','voided']) then raise exception 'The reserved basket changed'; end if;
  if checkout.method is distinct from p_sale->>'method' then raise exception 'The reserved payment method changed'; end if;
  -- UUID row ordering is shared with the web reservation coordinator.
  perform id from public.items where id in (
    select (value->>'itemId')::uuid from jsonb_array_elements(checkout.lines) where nullif(value->>'itemId','') is not null
  ) order by id for update;
  for l in select value from jsonb_array_elements(checkout.lines) loop
    q := (l->>'qty')::numeric; price := (l->>'price')::numeric;
    if q is null or q <= 0 or q > 100000 or q <> trunc(q) or price is null or price < 0 or price > 1000000 or price <> round(price,2) then raise exception 'Invalid quantity or price'; end if;
    if nullif(l->>'itemId','') is not null then
      select * into it from public.items where id=(l->>'itemId')::uuid;
      if not found then raise exception 'A reserved item is missing'; end if;
      -- The confirmed quote is frozen while the customer pays, even if staff
      -- change the catalogue price or archive the display listing meanwhile.
      current_qty := (it.stock->>'hawthorn')::numeric;
      select coalesce(sum(quantity),0) into own_reserved from public.commerce_reservations where order_id=p_sale_id and item_id=it.id and status='held';
      if own_reserved>0 then
        reserved := private.commerce_reserved_quantity(it.id,'hawthorn');
        if current_qty is null or current_qty-q < reserved-own_reserved then raise exception 'Reserved stock requires reconciliation'; end if;
        update public.items set stock=jsonb_set(stock,'{hawthorn}',to_jsonb(current_qty-q),true) where id=it.id;
        effects := effects || jsonb_build_array(jsonb_build_object('itemId',it.id,'qty',q));
      end if;
    else
      if coalesce((l->>'manual')::boolean,false) is not true or length(trim(coalesce(l->>'name','')))=0 then raise exception 'Ad hoc lines must be explicitly marked manual'; end if;
      l := jsonb_build_object('itemId',null,'name',left(trim(l->>'name'),500),'price',price,'qty',q,'manual',true);
    end if;
    lines := lines || jsonb_build_array(l); total := total + round(q*price,2); units := units+q;
  end loop;
  if units <> trunc(units) then raise exception 'Counter item counts must be whole units'; end if;
  if (p_sale->>'total')::numeric is distinct from total then raise exception 'The sale total changed. Review it before recording.'; end if;
  ms := floor(extract(epoch from clock_timestamp())*1000)::bigint;
  insert into public.sales(id,created_ms,day,studio,customer_name,phone,email,lines,item_count,total,method,note,steward_id,steward_email,voided,stock_effects)
  values(p_sale_id,ms,to_char(now() at time zone 'Australia/Melbourne','YYYY-MM-DD'),'hawthorn',left(coalesce(nullif(trim(p_sale->>'customerName'),''),'Walk-in'),500),
    left(p_sale->>'phone',100),left(p_sale->>'email',500),lines,units::integer,total,p_sale->>'method',left(p_sale->>'note',5000),auth.uid(),auth.jwt()->>'email',false,effects)
  returning to_jsonb(sales.*) into result;
  update public.commerce_reservations set status='committed' where order_id=p_sale_id and status='held';
  update private.counter_checkouts set status='committed',updated_at=now() where id=p_sale_id;
  insert into private.counter_operations(id,request,result,steward_id) values(p_sale_id,request,result,auth.uid());
  return result;
end $$;

create or replace function private.counter_set_sale_void(p_operation_id uuid,p_sale_id uuid,p_voided boolean,p_expected_voided boolean) returns jsonb
language plpgsql security definer set search_path='' as $$
declare previous private.counter_operations; sale public.sales; l jsonb; it public.items; qty numeric; result jsonb; request jsonb;
begin
  perform private.counter_authorize();
  if p_operation_id is null or p_sale_id is null or p_voided is null then raise exception 'Invalid void operation'; end if;
  request:=jsonb_build_object('kind','void','id',p_sale_id,'voided',p_voided,'expected',p_expected_voided);
  perform pg_advisory_xact_lock(hashtextextended(p_operation_id::text,0));
  select * into previous from private.counter_operations where id=p_operation_id;
  if found then
    if previous.request<>request then raise exception 'Operation ID already used'; end if; return previous.result;
  end if;
  -- Sale lock serializes void/restore; stock rows are always ordered.
  select * into sale from public.sales where id=p_sale_id for update;
  if not found then raise exception 'Sale not found'; end if;
  if sale.voided is distinct from p_expected_voided then raise exception 'The sale changed. Refresh before voiding or restoring.'; end if;
  if sale.method='square-online' then raise exception 'Online sales must be refunded through the store; stock is reconciled separately'; end if;
  if sale.stock_effects is null then raise exception 'Legacy sale: reconcile its stock before changing its void status'; end if;
  if sale.voided is distinct from p_voided then
    perform id from public.items where id in (select (value->>'itemId')::uuid from jsonb_array_elements(sale.stock_effects)) order by id for update;
    for l in select value from jsonb_array_elements(sale.stock_effects) loop
      select * into it from public.items where id=(l->>'itemId')::uuid;
      qty := (it.stock->>sale.studio)::numeric;
      if qty is null then raise exception 'The original tracked stock needs reconciliation'; end if;
      qty := qty + (case when p_voided then 1 else -1 end)*(l->>'qty')::numeric;
      if qty < private.commerce_reserved_quantity(it.id,sale.studio) then raise exception 'Not enough unreserved stock to restore this sale'; end if;
      update public.items set stock=jsonb_set(stock,array[sale.studio],to_jsonb(qty),true) where id=it.id;
    end loop;
    update public.sales set voided=p_voided where id=p_sale_id;
  end if;
  select to_jsonb(s.*) into result from public.sales s where id=p_sale_id;
  insert into private.counter_operations(id,request,result,steward_id) values(p_operation_id,request,result,auth.uid());
  return result;
end $$;

create or replace function private.counter_stock_change(p_operation_id uuid,p_studio text,p_changes jsonb,p_type text,p_note text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare previous private.counter_operations; request jsonb; c jsonb; it public.items; before_qty numeric; after_qty numeric; new_value numeric; result jsonb:='[]'; net numeric:=0;
begin
  perform private.counter_authorize();
  if p_operation_id is null or p_studio is distinct from 'hawthorn' or jsonb_typeof(p_changes) is distinct from 'array' or jsonb_array_length(p_changes) not between 1 and 2000 or p_type not in ('received','adjust','stocktake') then raise exception 'Invalid stock operation'; end if;
  if (select count(*)<>count(distinct value->>'itemId') from jsonb_array_elements(p_changes)) then raise exception 'Duplicate item in stock operation'; end if;
  request:=jsonb_build_object('kind','stock','studio',p_studio,'changes',p_changes,'type',p_type,'note',p_note);
  perform pg_advisory_xact_lock(hashtextextended(p_operation_id::text,0));
  select * into previous from private.counter_operations where id=p_operation_id;
  if found then if previous.request<>request then raise exception 'Operation ID already used'; end if; return previous.result; end if;
  perform id from public.items where id in (select (value->>'itemId')::uuid from jsonb_array_elements(p_changes)) order by id for update;
  for c in select value from jsonb_array_elements(p_changes) loop
    select * into it from public.items where id=(c->>'itemId')::uuid;
    if not found or it.archived then raise exception 'Item no longer available'; end if;
    before_qty := (it.stock->>p_studio)::numeric;
    if before_qty is null and exists(select 1 from private.counter_checkouts cc, lateral jsonb_array_elements(cc.lines) ln where cc.status in ('held','payment_pending') and ln->>'itemId'=it.id::text) then raise exception 'Finish or cancel the pending sale before counting this item'; end if;
    new_value := (c->>'value')::numeric;
    if new_value is null or abs(new_value)>1000000 or new_value<>round(new_value,2) then raise exception 'Invalid stock quantity'; end if;
    if c->>'mode'='delta' then
      if before_qty is null then raise exception 'Count this item before receiving or removing stock'; end if;
      after_qty:=before_qty+new_value;
    elsif c->>'mode'='count' then
      if not(c ? 'expected') or before_qty is distinct from (c->>'expected')::numeric then raise exception 'Stock changed during this count. Refresh and recount %.',it.name; end if;
      after_qty:=new_value;
    else raise exception 'Invalid stock mode'; end if;
    if after_qty < private.commerce_reserved_quantity(it.id,p_studio) then raise exception 'Count cannot be below stock reserved online for %',it.name; end if;
    update public.items set stock=jsonb_set(stock,array[p_studio],to_jsonb(after_qty),true) where id=it.id;
    net:=net+after_qty-coalesce(before_qty,0);
    result:=result||jsonb_build_array(jsonb_build_object('itemId',it.id,'name',it.name,'before',before_qty,'after',after_qty));
  end loop;
  insert into public.movements(id,at_ms,studio,by_steward,type,item_id,name,qty,before_qty,after_qty,note,changed,net_units,detail)
  values(p_operation_id,floor(extract(epoch from clock_timestamp())*1000)::bigint,p_studio,auth.uid(),p_type,
    case when jsonb_array_length(result)=1 then (result->0->>'itemId')::uuid else null end,
    case when jsonb_array_length(result)=1 then result->0->>'name' else null end,net,
    case when jsonb_array_length(result)=1 then (result->0->>'before')::numeric else null end,
    case when jsonb_array_length(result)=1 then (result->0->>'after')::numeric else null end,
    left(p_note,5000),jsonb_array_length(result),net,result);
  insert into private.counter_operations(id,request,result,steward_id) values(p_operation_id,request,result,auth.uid());
  return result;
end $$;

create or replace function private.counter_start_payment(p_sale_id uuid,p_method text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare checkout private.counter_checkouts;
begin
  perform private.counter_authorize();
  if p_method is null or p_method not in ('square','card','cash','transfer','invoice','stripe') then raise exception 'Invalid payment method'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_sale_id::text,0));
  select * into checkout from private.counter_checkouts where id=p_sale_id for update;
  if not found or checkout.status not in ('held','payment_pending') then raise exception 'This checkout is not awaiting payment'; end if;
  if checkout.status='payment_pending' and checkout.method is distinct from p_method then raise exception 'Reconcile the existing payment before changing method'; end if;
  update private.counter_checkouts set status='payment_pending',method=p_method,updated_at=now() where id=p_sale_id;
  return jsonb_build_object('id',p_sale_id,'status','payment_pending','method',p_method);
end $$;

create or replace function private.counter_cancel_checkout(p_sale_id uuid,p_no_payment_taken boolean default false,p_reason text default '') returns jsonb
language plpgsql security definer set search_path='' as $$
declare checkout private.counter_checkouts;
begin
  perform private.counter_authorize();
  perform pg_advisory_xact_lock(hashtextextended(p_sale_id::text,0));
  select * into checkout from private.counter_checkouts where id=p_sale_id;
  if not found then raise exception 'Checkout not found'; end if;
  if checkout.status='cancelled' then return jsonb_build_object('id',p_sale_id,'status','cancelled'); end if;
  if checkout.status='committed' then raise exception 'The sale was already recorded'; end if;
  if checkout.status='payment_pending' and (p_no_payment_taken is distinct from true or length(trim(coalesce(p_reason,'')))<10) then raise exception 'Payment may have been taken. Confirm the reader or bank result and record a reconciliation reason before releasing stock.'; end if;
  perform id from public.items where id in (select (value->>'itemId')::uuid from jsonb_array_elements(checkout.lines) where nullif(value->>'itemId','') is not null) order by id for update;
  update public.commerce_reservations set status='released' where order_id=p_sale_id and status='held';
  update private.counter_checkouts set status='cancelled',updated_at=now(),reconciliation_note=case when checkout.status='payment_pending' then left(p_reason,1000) || ' — ' || coalesce(auth.jwt()->>'email','') else 'Cancelled before payment' end where id=p_sale_id;
  return jsonb_build_object('id',p_sale_id,'status','cancelled');
end $$;

create or replace function private.counter_pending_checkouts() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
  perform private.counter_authorize();
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'status',status,'method',method,'payload',request,'lines',lines,'createdAt',created_at) order by created_at),'[]') into result
    from private.counter_checkouts where status in ('held','payment_pending');
  return result;
end $$;

create or replace function private.counter_get_checkout(p_sale_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare checkout private.counter_checkouts; sale_row jsonb;
begin
  perform private.counter_authorize();
  select * into checkout from private.counter_checkouts where id=p_sale_id;
  if not found then return null; end if;
  if checkout.status='committed' then select to_jsonb(s.*) into sale_row from public.sales s where id=p_sale_id; end if;
  return jsonb_build_object('id',checkout.id,'status',checkout.status,'method',checkout.method,'payload',checkout.request,'lines',checkout.lines,'sale',sale_row);
end $$;
create or replace function public.counter_get_checkout(p_sale_id uuid) returns jsonb language sql security invoker set search_path='' as $$ select private.counter_get_checkout(p_sale_id); $$;
revoke all on function private.counter_get_checkout(uuid),public.counter_get_checkout(uuid) from public,anon;
grant execute on function private.counter_get_checkout(uuid),public.counter_get_checkout(uuid) to authenticated;

create or replace function public.counter_prepare_checkout(p_sale_id uuid,p_sale jsonb) returns jsonb language sql security invoker set search_path='' as $$ select private.counter_prepare_checkout(p_sale_id,p_sale); $$;
create or replace function public.counter_start_payment(p_sale_id uuid,p_method text) returns jsonb language sql security invoker set search_path='' as $$ select private.counter_start_payment(p_sale_id,p_method); $$;
create or replace function public.counter_cancel_checkout(p_sale_id uuid,p_no_payment_taken boolean default false,p_reason text default '') returns jsonb language sql security invoker set search_path='' as $$ select private.counter_cancel_checkout(p_sale_id,p_no_payment_taken,p_reason); $$;
create or replace function public.counter_pending_checkouts() returns jsonb language sql security invoker set search_path='' as $$ select private.counter_pending_checkouts(); $$;
revoke all on function private.counter_prepare_checkout(uuid,jsonb),private.counter_start_payment(uuid,text),private.counter_cancel_checkout(uuid,boolean,text),private.counter_pending_checkouts() from public,anon;
grant execute on function private.counter_prepare_checkout(uuid,jsonb),private.counter_start_payment(uuid,text),private.counter_cancel_checkout(uuid,boolean,text),private.counter_pending_checkouts() to authenticated;
revoke all on function public.counter_prepare_checkout(uuid,jsonb),public.counter_start_payment(uuid,text),public.counter_cancel_checkout(uuid,boolean,text),public.counter_pending_checkouts() from public,anon;
grant execute on function public.counter_prepare_checkout(uuid,jsonb),public.counter_start_payment(uuid,text),public.counter_cancel_checkout(uuid,boolean,text),public.counter_pending_checkouts() to authenticated;

create or replace function public.counter_record_sale(p_sale_id uuid,p_sale jsonb) returns jsonb language sql security invoker set search_path='' as $$ select private.counter_record_sale(p_sale_id,p_sale); $$;
create or replace function public.counter_set_sale_void(p_operation_id uuid,p_sale_id uuid,p_voided boolean,p_expected_voided boolean) returns jsonb language sql security invoker set search_path='' as $$ select private.counter_set_sale_void(p_operation_id,p_sale_id,p_voided,p_expected_voided); $$;
create or replace function public.counter_adjust_stock(p_operation_id uuid,p_item_id uuid,p_studio text,p_mode text,p_value numeric,p_expected numeric,p_note text default '') returns jsonb language sql security invoker set search_path='' as $$ select private.counter_stock_change(p_operation_id,p_studio,jsonb_build_array(jsonb_build_object('itemId',p_item_id,'mode',p_mode,'value',p_value,'expected',p_expected)),case when p_mode='delta' and p_value>0 then 'received' else 'adjust' end,p_note); $$;
create or replace function public.counter_stocktake(p_operation_id uuid,p_studio text,p_counts jsonb) returns jsonb language sql security invoker set search_path='' as $$ select private.counter_stock_change(p_operation_id,p_studio,p_counts,'stocktake',''); $$;

revoke all on function private.counter_record_sale(uuid,jsonb), private.counter_set_sale_void(uuid,uuid,boolean,boolean), private.counter_stock_change(uuid,text,jsonb,text,text) from public,anon;
grant execute on function private.counter_record_sale(uuid,jsonb), private.counter_set_sale_void(uuid,uuid,boolean,boolean), private.counter_stock_change(uuid,text,jsonb,text,text) to authenticated;
revoke all on function public.counter_record_sale(uuid,jsonb), public.counter_set_sale_void(uuid,uuid,boolean,boolean), public.counter_adjust_stock(uuid,uuid,text,text,numeric,numeric,text), public.counter_stocktake(uuid,text,jsonb) from public,anon;
grant execute on function public.counter_record_sale(uuid,jsonb), public.counter_set_sale_void(uuid,uuid,boolean,boolean), public.counter_adjust_stock(uuid,uuid,text,text,numeric,numeric,text), public.counter_stocktake(uuid,text,jsonb) to authenticated;

-- Existing RLS still controls metadata and customer reads. Column privileges
-- close the old cached-stock path, including old tabs during coordinated rollout.
revoke insert,update,delete on public.items from public,anon,authenticated;
grant insert(id,name,price,sku,low_at,archived,scientific_name,plant_size,created_ms) on public.items to authenticated;
grant update(name,price,sku,low_at,archived,scientific_name,plant_size) on public.items to authenticated;
revoke insert,update,delete on public.sales from public,anon,authenticated;
grant update(email,phone,note,customer_name) on public.sales to authenticated;
revoke insert,update,delete on public.movements from public,anon,authenticated;
commit;
