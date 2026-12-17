-- One gallery per exact scientific name and Counter format. Keep existing
-- gallery IDs, upload paths, image order, actor IDs and published operations.
begin;
set local lock_timeout='5s';
lock table public.items in share mode;
lock table private.plant_photo_operations,private.plant_photo_species in access exclusive mode;

-- Only these six photos were reviewed as 14 cm. Compare the ordered URL
-- arrays, so an extra view or a replacement also stops the migration.
do $guard$
declare
  approved constant jsonb:='{
    "Brachyscome multifida":"216eafeb39abbda88530fd57b1c00ac2",
    "Bulbine bulbosa":"01543605a0a87e0f1f1b97b3da6f60b5",
    "Indigofera australis":"4c3995d7d07d8c6d558601f4dc14c64c",
    "Themeda triandra":"98821d16214046a21e4e84d5ab6dcf8a"
  }';
  observed jsonb;
  production boolean;
begin
  select public_origin='https://etusezzqkjvbyackadag.supabase.co' into strict production
    from private.store_photo_config where singleton;
  if (select md5(string_agg(scientific_name,E'\n' order by scientific_name collate "C"))
      from private.plant_photo_species) is distinct from 'fcd01716140522f372e1f0b2eca3c665' then
    raise exception 'Review changed plant identities before splitting galleries';
  end if;
  if exists(select 1 from private.plant_photo_operations where published_at is null) then
    raise exception 'Resolve pending plant uploads before splitting galleries';
  end if;
  select coalesce(jsonb_object_agg(scientific_name,md5(array_to_json(image_urls)::text)),'{}')
    into observed from private.plant_photo_species where cardinality(image_urls)>0;
  if not (approved @> observed) or (production and approved<>observed) then
    raise exception 'Confirm the size of changed plant photos before splitting galleries';
  end if;
end $guard$;

alter table private.plant_photo_species
  drop constraint plant_photo_species_scientific_name_key,
  add column plant_size text collate "C" not null default '14cm' check(plant_size in ('14cm','tubestock')),
  add column item_id uuid unique references public.items(id) on delete set null,
  add unique(scientific_name,plant_size);
alter table private.plant_photo_species alter column plant_size drop default;
insert into private.plant_photo_species(scientific_name,plant_size,published)
  select scientific_name,'tubestock',published from private.plant_photo_species where plant_size='14cm';

-- Match actual active rows only. Empty staging projects keep unbound, inert
-- galleries until an administrator explicitly links matching Counter items.
update private.plant_photo_species s set item_id=(
  select i.id from public.items i where not i.archived
    and i.scientific_name=s.scientific_name and i.plant_size=s.plant_size
);
do $guard$
begin
  if exists(select 1 from private.plant_photo_species where item_id is null and cardinality(image_urls)>0)
    or (exists(select 1 from private.store_photo_config where singleton and public_origin='https://etusezzqkjvbyackadag.supabase.co')
      and (select count(item_id) from private.plant_photo_species)<>680) then
    raise exception 'Review missing Counter plant variants before splitting galleries';
  end if;
end $guard$;

-- Pin the requested item to each operation. An old in-flight writer that
-- predates the schema change cannot create an operation without an item ID.
alter table private.plant_photo_operations add column item_id uuid;
update private.plant_photo_operations o set item_id=s.item_id
  from private.plant_photo_species s where s.species_id=o.species_id;
alter table private.plant_photo_operations alter column item_id set not null;

-- Old clients cannot safely distinguish two sizes. The old public endpoint
-- provides no overrides. Authenticated legacy editors must refresh.
create or replace function public.plant_species_gallery() returns jsonb
language sql stable security invoker set search_path='' as $$select '[]'::jsonb$$;
create or replace function private.store_get_plant_photos(p_species text[]) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  perform private.store_photo_authorize();
  raise exception 'Refresh Counter to choose the plant size' using errcode='22023';
end $$;
create or replace function private.store_prepare_plant_photo(
  p_operation_id uuid,p_species text,p_expected_image_url text,p_content_type text,p_size_bytes bigint,p_slot integer
) returns jsonb language plpgsql security definer set search_path='' as $$
begin
  perform private.store_photo_authorize();
  raise exception 'Refresh Counter to choose the plant size' using errcode='22023';
end $$;

-- Do not give public readers access to Counter items. The predicate reveals
-- only whether this exact pair has a current public gallery.
create function private.plant_size_visible(p_name text,p_size text) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(
    select 1 from private.plant_photo_species s join public.items i on i.id=s.item_id
    where s.scientific_name=p_name and s.plant_size=p_size and s.published and cardinality(s.image_urls)>0
      and not i.archived and i.scientific_name=s.scientific_name and i.plant_size=s.plant_size
  );
$$;
revoke all on function private.plant_size_visible(text,text) from public,anon,authenticated,service_role;
grant execute on function private.plant_size_visible(text,text) to anon,authenticated;
grant select(plant_size) on private.plant_photo_species to anon,authenticated;
alter policy plant_photos_published on private.plant_photo_species
  using (published and cardinality(image_urls)>0 and private.plant_size_visible(scientific_name,plant_size));

create function public.plant_size_gallery() returns jsonb
language sql stable security invoker set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object('scientific_name',scientific_name,
    'plant_size',plant_size,'image_urls',image_urls) order by scientific_name,plant_size),'[]'::jsonb)
  from private.plant_photo_species
  where published and cardinality(image_urls)>0 and private.plant_size_visible(scientific_name,plant_size);
$$;
revoke all on function public.plant_size_gallery() from public,anon,authenticated,service_role;
grant execute on function public.plant_size_gallery() to anon,authenticated;

create or replace function private.plant_photo_upload_allowed(p_path text) returns boolean
language sql stable security definer set search_path='' as $$
  select auth.uid() is not null and public.is_steward()
    and exists(select 1 from public.stewards s where s.email=lower(coalesce(auth.jwt()->>'email','')) and s.role in ('admin','steward'))
    and exists(
      select 1 from private.plant_photo_operations o
      join private.plant_photo_species s on s.species_id=o.species_id and s.item_id=o.item_id
      join public.items i on i.id=s.item_id and not i.archived
        and i.scientific_name=s.scientific_name and i.plant_size=s.plant_size
      where o.path=p_path and o.actor_id=auth.uid() and o.published_at is null
        and s.published and o.slot<=cardinality(s.image_urls)+1
        and s.image_urls[o.slot] is not distinct from o.expected_image_url
    );
$$;

create or replace function private.plant_photo_result(p_operation_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object(
    'operation_id',o.operation_id,'item_id',o.item_id,'plant_size',s.plant_size,
    'species',s.scientific_name,'species_id',o.species_id,'slot',o.slot,
    'bucket','plant-species-photos','path',o.path,'content_type','image/jpeg',
    'size_bytes',o.size_bytes,'max_bytes',5242880,'expected_image_url',o.expected_image_url,
    'image_url',o.image_url,'current_image_url',s.image_urls[o.slot],
    'uploaded',exists(select 1 from storage.objects f where f.bucket_id='plant-species-photos' and f.name=o.path
      and f.archived_at is null and not coalesce(f.is_delete_marker,false)),
    'status',case when o.published_at is null then 'prepared' else 'published' end,
    'product_published',s.published and i.id is not null
  ) from private.plant_photo_operations o join private.plant_photo_species s on s.species_id=o.species_id
    left join public.items i on i.id=o.item_id and i.id=s.item_id and not i.archived
      and i.scientific_name=s.scientific_name and i.plant_size=s.plant_size
    where o.operation_id=p_operation_id;
$$;

create function private.store_get_plant_size_photos(p_item_ids uuid[]) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
  perform private.store_photo_authorize();
  if p_item_ids is null or cardinality(p_item_ids) not between 1 and 1000
    or array_ndims(p_item_ids)<>1 or exists(select 1 from unnest(p_item_ids) n where n is null) then
    raise exception 'Choose up to 1000 Counter plant items' using errcode='22023';
  end if;
  with requested as (select distinct unnest(p_item_ids) as id)
  select jsonb_agg(jsonb_build_object(
    'item_id',r.id,'species',s.scientific_name,'plant_size',s.plant_size,'species_id',s.species_id,
    'published',coalesce(s.published,false),'eligible',coalesce(s.published,false),
    'image_url',case when s.published then s.image_urls[1] end,
    'image_url_2',case when s.published then s.image_urls[2] end,
    'image_url_3',case when s.published then s.image_urls[3] end
  ) order by r.id) into result
  from requested r left join public.items i on i.id=r.id and not i.archived
    left join private.plant_photo_species s on s.item_id=i.id
      and s.scientific_name=i.scientific_name and s.plant_size=i.plant_size;
  return result;
end $$;

create function private.store_prepare_plant_size_photo(
  p_operation_id uuid,p_item_id uuid,p_expected_image_url text,p_content_type text,p_size_bytes bigint,p_slot integer
) returns jsonb language plpgsql security definer set search_path='' as $$
declare op private.plant_photo_operations; species private.plant_photo_species; origin text; object_path text;
begin
  perform private.store_photo_authorize();
  if p_operation_id is null or p_item_id is null
    or p_content_type is distinct from 'image/jpeg' or p_size_bytes is null or p_size_bytes not between 1 and 5242880
    or p_slot is null or p_slot not between 1 and 3 or length(p_expected_image_url)>2048 then
    raise exception 'Choose a plant size, a photo position and a JPEG up to 5 MiB' using errcode='22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('plant-photo:'||p_operation_id::text,0));
  select * into op from private.plant_photo_operations where operation_id=p_operation_id;
  if found then
    if op.actor_id<>auth.uid() or op.slot<>p_slot or op.expected_image_url is distinct from p_expected_image_url
      or op.size_bytes<>p_size_bytes or op.item_id<>p_item_id then
      raise exception 'This photo operation belongs to a different request' using errcode='22023';
    end if;
    return private.plant_photo_result(p_operation_id);
  end if;
  select public_origin into origin from private.store_photo_config where singleton;
  if origin is null then raise exception 'Photo uploads are not configured yet' using errcode='55000'; end if;
  select s.* into species from private.plant_photo_species s join public.items i on i.id=s.item_id
    where s.item_id=p_item_id and not i.archived and i.scientific_name=s.scientific_name and i.plant_size=s.plant_size
    for share of i for update of s;
  if not found or not species.published then
    raise exception 'Choose an active published plant size' using errcode='22023';
  end if;
  if p_slot>cardinality(species.image_urls)+1 then
    raise exception 'Publish the previous photo first' using errcode='22023';
  end if;
  if species.image_urls[p_slot] is distinct from p_expected_image_url then
    raise exception 'The plant photo changed. Refresh before replacing it' using errcode='40001';
  end if;
  object_path:=species.species_id::text||'/'||p_operation_id::text||'.jpg';
  insert into private.plant_photo_operations(operation_id,item_id,species_id,actor_id,slot,expected_image_url,path,image_url,size_bytes)
    values(p_operation_id,p_item_id,species.species_id,auth.uid(),p_slot,p_expected_image_url,object_path,
      origin||'/storage/v1/object/public/plant-species-photos/'||object_path,p_size_bytes);
  return private.plant_photo_result(p_operation_id);
end $$;

create or replace function private.store_publish_plant_photo(p_operation_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare op private.plant_photo_operations; species private.plant_photo_species; object storage.objects;
begin
  perform private.store_photo_authorize();
  if p_operation_id is null then raise exception 'A photo operation is required' using errcode='22023'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('plant-photo:'||p_operation_id::text,0));
  select * into op from private.plant_photo_operations where operation_id=p_operation_id;
  if not found or op.actor_id<>auth.uid() then raise exception 'Photo operation not found' using errcode='42501'; end if;
  if op.published_at is not null then return private.plant_photo_result(p_operation_id); end if;
  select s.* into species from private.plant_photo_species s join public.items i on i.id=s.item_id
    where s.species_id=op.species_id and s.item_id=op.item_id
      and not i.archived and i.scientific_name=s.scientific_name and i.plant_size=s.plant_size
    for share of i for update of s;
  if not found or not species.published then raise exception 'Choose an active published plant size' using errcode='22023'; end if;
  if op.slot>cardinality(species.image_urls)+1 or species.image_urls[op.slot] is distinct from op.expected_image_url then
    raise exception 'The plant photo changed. Refresh before replacing it' using errcode='40001';
  end if;
  select * into object from storage.objects where bucket_id='plant-species-photos' and name=op.path
    and archived_at is null and not coalesce(is_delete_marker,false) for share;
  if not found then raise exception 'The photo upload is incomplete. Retry this operation' using errcode='55000'; end if;
  if object.owner_id is distinct from op.actor_id::text or object.metadata->>'mimetype' is distinct from 'image/jpeg'
    or coalesce(object.metadata->>'size','') !~ '^[0-9]+$' then
    raise exception 'The uploaded file does not match this photo operation' using errcode='22023';
  end if;
  if (object.metadata->>'size')::numeric<>op.size_bytes then
    raise exception 'The uploaded file size does not match this photo operation' using errcode='22023';
  end if;
  update private.plant_photo_species set image_urls[op.slot]=op.image_url where species_id=op.species_id;
  update private.plant_photo_operations set published_at=now() where operation_id=p_operation_id;
  return private.plant_photo_result(p_operation_id);
end $$;

create function public.store_get_plant_size_photos(p_item_ids uuid[]) returns jsonb
language sql stable security invoker set search_path='' as $$ select private.store_get_plant_size_photos(p_item_ids) $$;
create function public.store_prepare_plant_size_photo(
  p_operation_id uuid,p_item_id uuid,p_expected_image_url text,p_content_type text,p_size_bytes bigint,p_slot integer
) returns jsonb language sql security invoker set search_path='' as $$
  select private.store_prepare_plant_size_photo(p_operation_id,p_item_id,p_expected_image_url,p_content_type,p_size_bytes,p_slot)
$$;
revoke all on function private.store_get_plant_size_photos(uuid[]),public.store_get_plant_size_photos(uuid[]),
  private.store_prepare_plant_size_photo(uuid,uuid,text,text,bigint,integer),
  public.store_prepare_plant_size_photo(uuid,uuid,text,text,bigint,integer)
  from public,anon,authenticated,service_role;
grant execute on function private.store_get_plant_size_photos(uuid[]),public.store_get_plant_size_photos(uuid[]),
  private.store_prepare_plant_size_photo(uuid,uuid,text,text,bigint,integer),
  public.store_prepare_plant_size_photo(uuid,uuid,text,text,bigint,integer)
  to authenticated;

commit;
