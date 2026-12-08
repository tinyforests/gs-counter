-- Adds identity for staff-priced plant variants. No product, price, stock,
-- customer, sales or permissions data is inserted or changed.
begin;
alter table public.items add column if not exists scientific_name text;
alter table public.items add column if not exists plant_size text;
comment on column public.items.scientific_name is 'Exact FMEG scientific name, including subspecies and qualifiers; null for non-plant or unlinked legacy items.';
comment on column public.items.plant_size is 'Staff-confirmed pot size or plant format; no default inferred from ecological palette.';

alter table public.items add constraint items_plant_price_and_size
  check (scientific_name is null or (length(btrim(scientific_name)) > 0 and plant_size is not null and length(btrim(plant_size)) > 0 and price > 0));
create unique index items_active_plant_variant_key
  on public.items (lower(scientific_name), lower(btrim(plant_size)))
  where scientific_name is not null and not archived;
commit;
