-- Mont Albert has closed. Hawthorn is the only studio.
-- Applied to the live database 5 Dec 2026.
--
-- The counts are cleared rather than merged into Hawthorn: not everything
-- necessarily made the move, so a real stocktake at Hawthorn is the honest
-- starting point. Removing the key (rather than setting it to 0) makes each
-- item read as "not counted here", which is what prompts that stocktake.
--
-- What was there is recorded first, as one movement row, so closing a studio
-- does not quietly erase 190 units of history.
insert into public.movements (id, at_ms, studio, type, name, changed, net_units, note, detail)
select gen_random_uuid(), (extract(epoch from now()) * 1000)::bigint, 'mont-albert', 'studio-closed',
  'Mont Albert closed — counts cleared, stocktake to follow at Hawthorn',
  count(*)::int, -sum((stock->>'mont-albert')::numeric),
  'Stock counts held at Mont Albert when the studio closed. Cleared, not moved: what actually travelled is settled by the Hawthorn stocktake.',
  jsonb_agg(jsonb_build_object('sku', sku, 'name', name, 'was', (stock->>'mont-albert')::numeric) order by sku)
from public.items where stock ? 'mont-albert';

update public.items set stock = stock - 'mont-albert' where stock ? 'mont-albert';

-- config.js moves the studio from STUDIOS to PAST_STUDIOS in the same change,
-- so old sales, visits and movements keep naming it instead of reading "—".
