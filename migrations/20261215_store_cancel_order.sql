-- Cancel a paid store order.
--
-- Until now a paid online order could only be held: the screen said to handle
-- a refund in Square, but nothing marked the order cancelled or put the stock
-- back. This adds that step.
--
-- Preconditions (all checked under the order row lock):
--   * the steward is signed in and on the steward list
--   * the order is paid, not yet collected or dispatched, and ON HOLD
--     (hold first, refund in Square, then cancel: the existing workflow)
--   * the steward confirms the Square refund is done (p_refunded)
--   * the hold version matches what the steward was looking at
-- Effects, in one transaction:
--   * each item in the order's sale goes back into Hawthorn stock
--   * the matching sale (sales.id = order id) is marked voided, with a note
--   * the order becomes status 'cancelled', hold cleared, reason recorded
--   * an operator event is logged; retries with the same operation id are safe
-- It does not refund anything or email the customer: Square does the refund.
--
-- Applied 15 Dec 2026 via the Supabase MCP.
begin;

alter table public.store_orders drop constraint if exists store_orders_status_check;
alter table public.store_orders add constraint store_orders_status_check
  check (status = any (array['reserved','processing','review','paid','failed','cancelled']));
alter table public.store_orders add column if not exists cancelled_at timestamptz;
alter table public.store_orders add column if not exists cancelled_by text;
alter table public.store_orders add column if not exists cancel_reason text;

create or replace function private.store_cancel_order(
  p_operation_id uuid, p_order_id uuid, p_expected_hold_version bigint, p_reason text, p_refunded boolean)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare o public.store_orders%rowtype; s public.sales%rowtype; prior private.store_operator_events%rowtype;
  payload jsonb; reason text; l jsonb; qty numeric;
begin
  perform private.counter_authorize();
  reason := btrim(p_reason, E' \t\n\r');
  if p_operation_id is null or p_order_id is null or p_expected_hold_version is null
     or reason is null or length(reason) not between 1 and 1000 then
    raise exception 'Invalid cancellation; a reason is required';
  end if;
  if p_refunded is not true then
    raise exception 'Refund the payment in Square first, then confirm it here';
  end if;
  payload := jsonb_build_object('action','cancel','expected_hold_version',p_expected_hold_version,'reason',reason);

  select * into o from public.store_orders where id = p_order_id for update;
  if not found then raise exception 'Order not found'; end if;
  select * into prior from private.store_operator_events where operation_id = p_operation_id;
  if found then
    if prior.order_id <> p_order_id or prior.payload is distinct from payload then raise exception 'Operation reference reused'; end if;
    return jsonb_build_object('order_id', o.id, 'status', o.status);
  end if;
  if o.status <> 'paid' or not o.fulfilment_hold
     or o.fulfilment_status not in ('unfulfilled','ready_for_pickup')
     or o.fulfilment_hold_version <> p_expected_hold_version then
    raise exception 'Only a paid, uncollected order that is on hold can be cancelled. Refresh and check its status.';
  end if;

  -- Put the stock back, using the sale the order created when it was paid.
  select * into s from public.sales where id = o.id for update;
  if found and not s.voided then
    perform i.id from public.items i
      where i.id in (select (e->>'itemId')::uuid from jsonb_array_elements(coalesce(s.stock_effects,'[]'::jsonb)) e)
      order by i.id for update;
    for l in select value from jsonb_array_elements(coalesce(s.stock_effects,'[]'::jsonb)) loop
      select (stock->>s.studio)::numeric into qty from public.items where id = (l->>'itemId')::uuid;
      if qty is null then raise exception 'Stock for this item needs reconciling before the order can be cancelled'; end if;
      update public.items set stock = jsonb_set(stock, array[s.studio], to_jsonb(qty + (l->>'qty')::numeric), true)
        where id = (l->>'itemId')::uuid;
    end loop;
    update public.sales set voided = true,
      note = coalesce(note,'') || '; cancelled ' || to_char(now() at time zone 'Australia/Melbourne','YYYY-MM-DD') || ': ' || reason
      where id = s.id;
  end if;

  update public.store_orders set status = 'cancelled', fulfilment_hold = false,
    hold_reason = null, held_by = null, held_at = null,
    fulfilment_hold_version = fulfilment_hold_version + 1,
    cancelled_at = now(), cancelled_by = auth.jwt()->>'email', cancel_reason = reason, updated_at = now()
    where id = p_order_id;
  insert into private.store_operator_events(operation_id, order_id, actor_id, actor_email, payload)
    values (p_operation_id, p_order_id, auth.uid(), auth.jwt()->>'email', payload);
  return jsonb_build_object('order_id', p_order_id, 'status', 'cancelled');
end $$;
revoke all on function private.store_cancel_order(uuid,uuid,bigint,text,boolean) from public, anon, service_role;
grant execute on function private.store_cancel_order(uuid,uuid,bigint,text,boolean) to authenticated;

create or replace function public.store_cancel_order(
  p_operation_id uuid, p_order_id uuid, p_expected_hold_version bigint, p_reason text, p_refunded boolean)
returns jsonb language sql set search_path to '' as $$
  select private.store_cancel_order(p_operation_id, p_order_id, p_expected_hold_version, p_reason, p_refunded);
$$;
revoke all on function public.store_cancel_order(uuid,uuid,bigint,text,boolean) from public, anon;
grant execute on function public.store_cancel_order(uuid,uuid,bigint,text,boolean) to authenticated;

commit;
