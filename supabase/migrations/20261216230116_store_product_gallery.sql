-- Keep all original product image URLs, immutable upload paths, and operation IDs.
-- Legacy requests replay as slot 1. A gallery can have zero to three photos, in order.
begin;

alter table public.store_products
  add column image_url_2 text check(image_url_2 is null or image_url_2 ~ '^https://'),
  add column image_url_3 text check(image_url_3 is null or image_url_3 ~ '^https://'),
  add constraint store_products_gallery_order check(
    (image_url_2 is null or image_url is not null) and
    (image_url_3 is null or image_url_2 is not null)
  );
alter table private.store_photo_operations
  add column slot smallint not null default 1 check(slot between 1 and 3);
-- The existing column-specific curation grants exclude new image columns.
revoke insert(image_url_2,image_url_3),update(image_url_2,image_url_3)
  on public.store_products from authenticated,anon;

-- Preserve the original immutable insert path and require the expected URL for this slot.
create or replace function private.store_photo_upload_allowed(p_path text) returns boolean
language sql stable security definer set search_path='' as $$
  select auth.uid() is not null and public.is_steward()
    and exists(select 1 from public.stewards s where s.email=lower(coalesce(auth.jwt()->>'email','')) and s.role in('admin','steward'))
    and exists(
      select 1 from private.store_photo_operations o
      join public.items i on i.id=o.item_id
      join public.store_products p on p.item_id=i.id
      where o.path=p_path and o.actor_id=auth.uid() and o.published_at is null
        and p.published
        and not i.archived and i.scientific_name is null and i.plant_size is null
        and (o.slot=1 or (o.slot=2 and p.image_url is not null) or (o.slot=3 and p.image_url_2 is not null))
        and (array[p.image_url,p.image_url_2,p.image_url_3])[o.slot] is not distinct from o.expected_image_url
    );
$$;

create or replace function private.store_photo_result(p_operation_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object(
    'operation_id',o.operation_id,'item_id',o.item_id,'bucket','store-product-photos',
    'path',o.path,'content_type',o.content_type,'size_bytes',o.size_bytes,'max_bytes',5242880,
    'expected_image_url',o.expected_image_url,'image_url',o.image_url,'slot',o.slot,
    'current_image_url',(array[p.image_url,p.image_url_2,p.image_url_3])[o.slot],
    'uploaded',exists(select 1 from storage.objects s where s.bucket_id='store-product-photos' and s.name=o.path and s.archived_at is null and not coalesce(s.is_delete_marker,false)),
    'status',case when o.published_at is null then 'prepared' else 'published' end,
    'product_published',coalesce(p.published,false)
  ) from private.store_photo_operations o left join public.store_products p on p.item_id=o.item_id
  where o.operation_id=p_operation_id;
$$;

create or replace function private.store_get_product_photos(p_item_ids uuid[]) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
  perform private.store_photo_authorize();
  if cardinality(p_item_ids)>1000 then raise exception 'Request at most 1000 product photos' using errcode='22023'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('item_id',q.id,'image_url',q.image_url,
    'image_url_2',q.image_url_2,'image_url_3',q.image_url_3,
    'published',coalesce(q.published,false),
    'eligible',q.store_item_id is not null and q.existing_id is not null and coalesce(q.published,false) and not q.archived and q.scientific_name is null and q.plant_size is null)
    order by q.id),'[]'::jsonb) into result
  from (
    with requested as (
      select distinct unnest(p_item_ids) as id where p_item_ids is not null
      union select item_id from public.store_products where p_item_ids is null
    )
    select r.id,i.id existing_id,i.archived,i.scientific_name,i.plant_size,p.item_id store_item_id,p.image_url,p.image_url_2,p.image_url_3,p.published
    from requested r left join public.items i on i.id=r.id left join public.store_products p on p.item_id=i.id
    order by r.id limit 1000
  ) q;
  return result;
end $$;

create function private.store_prepare_gallery_photo(
  p_operation_id uuid,p_item_id uuid,p_expected_image_url text,p_content_type text,p_size_bytes bigint,p_slot integer
) returns jsonb language plpgsql security definer set search_path='' as $$
declare op private.store_photo_operations; item public.items; product public.store_products;
  payload jsonb; origin text; object_path text; extension text;
begin
  perform private.store_photo_authorize();
  if p_slot is null or p_slot not between 1 and 3 then
    raise exception 'Choose a photo position from 1 to 3' using errcode='22023';
  end if;
  if p_operation_id is null or p_item_id is null or p_content_type is null
    or p_content_type not in('image/jpeg','image/png','image/webp')
    or p_size_bytes is null or p_size_bytes not between 1 and 5242880
    or length(p_expected_image_url)>2048 then
    raise exception 'Choose a JPEG, PNG or WebP photo up to 5 MiB' using errcode='22023';
  end if;
  -- Compare the immutable slot separately so pre-gallery requests remain replayable.
  payload:=jsonb_build_object('item_id',p_item_id,'expected_image_url',p_expected_image_url,'content_type',p_content_type,'size_bytes',p_size_bytes);
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('store-photo:'||p_operation_id::text,0));
  select * into op from private.store_photo_operations where operation_id=p_operation_id;
  if found then
    if op.actor_id<>auth.uid() or op.slot<>p_slot or op.request<>payload then
      raise exception 'This photo operation belongs to a different request' using errcode='22023';
    end if;
    return private.store_photo_result(p_operation_id); -- exact replay before stale checks
  end if;
  select public_origin into origin from private.store_photo_config where singleton;
  if origin is null then raise exception 'Photo uploads are not configured yet' using errcode='55000'; end if;
  select * into item from public.items where id=p_item_id for update;
  if not found or item.archived or item.scientific_name is not null or item.plant_size is not null then
    raise exception 'Choose an active non-plant store item' using errcode='22023';
  end if;
  select * into product from public.store_products where item_id=p_item_id for update;
  if not found or not product.published then raise exception 'Choose an item already published in the store' using errcode='22023'; end if;
  if (p_slot=2 and product.image_url is null) or (p_slot=3 and product.image_url_2 is null) then
    raise exception 'Publish the previous photo first' using errcode='22023';
  end if;
  if (array[product.image_url,product.image_url_2,product.image_url_3])[p_slot] is distinct from p_expected_image_url then
    raise exception 'The product photo changed; refresh before replacing it' using errcode='40001';
  end if;
  extension:=case p_content_type when 'image/jpeg' then 'jpg' when 'image/png' then 'png' else 'webp' end;
  object_path:=p_item_id::text||'/'||p_operation_id::text||'.'||extension;
  insert into private.store_photo_operations(operation_id,item_id,actor_id,slot,request,expected_image_url,path,image_url,content_type,size_bytes)
    values(p_operation_id,p_item_id,auth.uid(),p_slot,payload,p_expected_image_url,object_path,
      origin||'/storage/v1/object/public/store-product-photos/'||object_path,p_content_type,p_size_bytes);
  return private.store_photo_result(p_operation_id);
end $$;

-- Existing phones still call the original five-argument RPC for the cover photo.
create or replace function private.store_prepare_product_photo(
  p_operation_id uuid,p_item_id uuid,p_expected_image_url text,p_content_type text,p_size_bytes bigint
) returns jsonb language sql security invoker set search_path='' as $$
  select private.store_prepare_gallery_photo(p_operation_id,p_item_id,p_expected_image_url,p_content_type,p_size_bytes,1)
$$;

create function public.store_prepare_gallery_photo(
  p_operation_id uuid,p_item_id uuid,p_expected_image_url text,p_content_type text,p_size_bytes bigint,p_slot integer
) returns jsonb language sql security invoker set search_path='' as $$
  select private.store_prepare_gallery_photo(p_operation_id,p_item_id,p_expected_image_url,p_content_type,p_size_bytes,p_slot)
$$;

revoke all on function private.store_prepare_gallery_photo(uuid,uuid,text,text,bigint,integer),
  public.store_prepare_gallery_photo(uuid,uuid,text,text,bigint,integer)
  from public,anon,authenticated,service_role;
grant execute on function private.store_prepare_gallery_photo(uuid,uuid,text,text,bigint,integer),
  public.store_prepare_gallery_photo(uuid,uuid,text,text,bigint,integer)
  to authenticated;

create or replace function private.store_publish_product_photo(p_operation_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare op private.store_photo_operations; item public.items; product public.store_products; object storage.objects;
begin
  perform private.store_photo_authorize();
  if p_operation_id is null then raise exception 'A photo operation is required' using errcode='22023'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('store-photo:'||p_operation_id::text,0));
  select * into op from private.store_photo_operations where operation_id=p_operation_id;
  if not found or op.actor_id<>auth.uid() then raise exception 'Photo operation not found' using errcode='42501'; end if;
  if op.published_at is not null then return private.store_photo_result(p_operation_id); end if;
  select * into item from public.items where id=op.item_id for update;
  if not found or item.archived or item.scientific_name is not null or item.plant_size is not null then
    raise exception 'Choose an active non-plant store item' using errcode='22023';
  end if;
  select * into product from public.store_products where item_id=op.item_id for update;
  if not found or not product.published then raise exception 'Choose an item already published in the store' using errcode='22023'; end if;
  if (op.slot=2 and product.image_url is null) or (op.slot=3 and product.image_url_2 is null) then
    raise exception 'Publish the previous photo first' using errcode='22023';
  end if;
  if (array[product.image_url,product.image_url_2,product.image_url_3])[op.slot] is distinct from op.expected_image_url then
    raise exception 'The product photo changed; refresh before replacing it' using errcode='40001';
  end if;
  select * into object from storage.objects where bucket_id='store-product-photos' and name=op.path
    and archived_at is null and not coalesce(is_delete_marker,false) for share;
  if not found then raise exception 'The photo upload is not complete; retry this operation' using errcode='55000'; end if;
  if object.owner_id is distinct from op.actor_id::text
    or object.metadata->>'mimetype' is distinct from op.content_type
    or coalesce(object.metadata->>'size','') !~ '^[0-9]+$' then
    raise exception 'The uploaded file does not match this photo operation' using errcode='22023';
  end if;
  if (object.metadata->>'size')::numeric<>op.size_bytes then
    raise exception 'The uploaded file size does not match this photo operation' using errcode='22023';
  end if;
  case op.slot
    when 1 then update public.store_products set image_url=op.image_url where item_id=op.item_id;
    when 2 then update public.store_products set image_url_2=op.image_url where item_id=op.item_id;
    when 3 then update public.store_products set image_url_3=op.image_url where item_id=op.item_id;
  end case;
  update private.store_photo_operations set published_at=now() where operation_id=p_operation_id;
  return private.store_photo_result(p_operation_id);
end $$;

-- Preserve the existing service-only catalogue, stock calculation and legacy image_url.
CREATE OR REPLACE FUNCTION public.store_catalog()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY INVOKER
 SET search_path TO ''
AS $function$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',i.id,'name',i.name,'price_cents',(i.price*100)::bigint,
    'category',p.category,'slug',coalesce(p.slug,i.id::text),'sku',i.sku,
    'image_url',p.image_url,
    'image_urls',array_remove(array[p.image_url,p.image_url_2,p.image_url_3],null),
    'description',p.description,'postable',p.postable,
    'stock',case when jsonb_typeof(i.stock->'hawthorn')='number'
      then greatest(0,(i.stock->>'hawthorn')::numeric-public.commerce_reserved_quantity(i.id,'hawthorn'))
      else null end
  ) order by i.name),'[]'::jsonb)
  from public.store_products p join public.items i on i.id=p.item_id
  where p.published and not i.archived and i.price>0
    and i.scientific_name is null and i.plant_size is null;
$function$;

revoke all on function public.store_catalog() from public,anon,authenticated;
grant execute on function public.store_catalog() to service_role;

commit;
