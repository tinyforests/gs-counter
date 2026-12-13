-- Product photos: authenticated steward uploads, immutable objects and CAS publication.
-- Bind private.store_photo_config.public_origin for the target project after deployment.
-- This migration does not upload/delete objects or change any product image, price or stock.
begin;

create table private.store_photo_config (
  singleton boolean primary key default true check(singleton),
  public_origin text check(public_origin is null or public_origin ~ '^https://[a-z0-9]{20}\.supabase\.co$')
);
insert into private.store_photo_config(singleton) values(true);
alter table private.store_photo_config enable row level security;
revoke all on private.store_photo_config from public,anon,authenticated,service_role;

create table private.store_photo_operations (
  operation_id uuid primary key,
  item_id uuid not null references public.items(id),
  actor_id uuid not null,
  request jsonb not null,
  expected_image_url text,
  path text not null unique,
  image_url text not null,
  content_type text not null check(content_type in('image/jpeg','image/png','image/webp')),
  size_bytes bigint not null check(size_bytes between 1 and 5242880),
  created_at timestamptz not null default now(),
  published_at timestamptz
);
create index store_photo_operations_item on private.store_photo_operations(item_id,created_at);
alter table private.store_photo_operations enable row level security;
revoke all on private.store_photo_operations from public,anon,authenticated,service_role;

-- A dedicated new bucket must not inherit unreviewed bucket configuration.
do $$ begin
  if exists(select 1 from storage.buckets where id='store-product-photos') then
    raise exception 'store-product-photos bucket already exists; inspect before applying this migration';
  end if;
end $$;
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('store-product-photos','store-product-photos',true,5242880,array['image/jpeg','image/png','image/webp']);

create function private.store_photo_authorize() returns void
language plpgsql stable security definer set search_path='' as $$
begin
  if auth.uid() is null or not public.is_steward() or not exists(
    select 1 from public.stewards s
    where s.email=lower(coalesce(auth.jwt()->>'email','')) and s.role in('admin','steward')
  ) then
    raise exception 'Only signed-in stewards can manage store photos' using errcode='42501';
  end if;
end $$;

-- Only a server-created path, for this caller and this active store item, can be uploaded.
-- Metadata is checked at publication: Storage's INSERT permission preflight may omit it.
create function private.store_photo_upload_allowed(p_path text) returns boolean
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
        and p.image_url is not distinct from o.expected_image_url
    );
$$;

-- Restrictive guards keep this bucket immutable even if another broad policy is added.
create policy store_photo_insert_guard on storage.objects as restrictive for insert to authenticated
  with check(bucket_id <> 'store-product-photos' or private.store_photo_upload_allowed(name));
create policy store_photo_insert on storage.objects for insert to authenticated
  with check(bucket_id='store-product-photos' and private.store_photo_upload_allowed(name));
create policy store_photo_no_update on storage.objects as restrictive for update to authenticated
  using(bucket_id <> 'store-product-photos') with check(bucket_id <> 'store-product-photos');
create policy store_photo_no_delete on storage.objects as restrictive for delete to authenticated
  using(bucket_id <> 'store-product-photos');
create policy store_photo_anon_no_insert on storage.objects as restrictive for insert to anon
  with check(bucket_id <> 'store-product-photos');
create policy store_photo_anon_no_update on storage.objects as restrictive for update to anon
  using(bucket_id <> 'store-product-photos') with check(bucket_id <> 'store-product-photos');
create policy store_photo_anon_no_delete on storage.objects as restrictive for delete to anon
  using(bucket_id <> 'store-product-photos');

-- Staff can still edit non-photo curation metadata under the existing steward RLS.
-- Image changes must use the RPC; deletion/recreation must not reset a photo CAS.
revoke insert,update,delete on public.store_products from authenticated;
revoke insert(image_url),update(image_url) on public.store_products from authenticated;
grant insert(item_id,category,slug,description,published,postable) on public.store_products to authenticated;
grant update(category,slug,description,published,postable) on public.store_products to authenticated;

create function private.store_photo_result(p_operation_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object(
    'operation_id',o.operation_id,'item_id',o.item_id,'bucket','store-product-photos',
    'path',o.path,'content_type',o.content_type,'size_bytes',o.size_bytes,'max_bytes',5242880,
    'expected_image_url',o.expected_image_url,'image_url',o.image_url,'current_image_url',p.image_url,
    'uploaded',exists(select 1 from storage.objects s where s.bucket_id='store-product-photos' and s.name=o.path and s.archived_at is null and not coalesce(s.is_delete_marker,false)),
    'status',case when o.published_at is null then 'prepared' else 'published' end,
    'product_published',coalesce(p.published,false)
  ) from private.store_photo_operations o left join public.store_products p on p.item_id=o.item_id
  where o.operation_id=p_operation_id;
$$;

create function private.store_get_product_photos(p_item_ids uuid[]) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
  perform private.store_photo_authorize();
  if cardinality(p_item_ids)>1000 then raise exception 'Request at most 1000 product photos' using errcode='22023'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('item_id',q.id,'image_url',q.image_url,
    'published',coalesce(q.published,false),
    'eligible',q.store_item_id is not null and q.existing_id is not null and coalesce(q.published,false) and not q.archived and q.scientific_name is null and q.plant_size is null)
    order by q.id),'[]'::jsonb) into result
  from (
    with requested as (
      select distinct unnest(p_item_ids) as id where p_item_ids is not null
      union select item_id from public.store_products where p_item_ids is null
    )
    select r.id,i.id existing_id,i.archived,i.scientific_name,i.plant_size,p.item_id store_item_id,p.image_url,p.published
    from requested r left join public.items i on i.id=r.id left join public.store_products p on p.item_id=i.id
    order by r.id limit 1000
  ) q;
  return result;
end $$;

create function private.store_prepare_product_photo(
  p_operation_id uuid,p_item_id uuid,p_expected_image_url text,p_content_type text,p_size_bytes bigint
) returns jsonb language plpgsql security definer set search_path='' as $$
declare op private.store_photo_operations; item public.items; product public.store_products;
  payload jsonb; origin text; object_path text; extension text;
begin
  perform private.store_photo_authorize();
  if p_operation_id is null or p_item_id is null or p_content_type is null
    or p_content_type not in('image/jpeg','image/png','image/webp')
    or p_size_bytes is null or p_size_bytes not between 1 and 5242880
    or length(p_expected_image_url)>2048 then
    raise exception 'Choose a JPEG, PNG or WebP photo up to 5 MiB' using errcode='22023';
  end if;
  payload:=jsonb_build_object('item_id',p_item_id,'expected_image_url',p_expected_image_url,'content_type',p_content_type,'size_bytes',p_size_bytes);
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('store-photo:'||p_operation_id::text,0));
  select * into op from private.store_photo_operations where operation_id=p_operation_id;
  if found then
    if op.actor_id<>auth.uid() or op.request<>payload then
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
  if product.image_url is distinct from p_expected_image_url then
    raise exception 'The product photo changed; refresh before replacing it' using errcode='40001';
  end if;
  extension:=case p_content_type when 'image/jpeg' then 'jpg' when 'image/png' then 'png' else 'webp' end;
  object_path:=p_item_id::text||'/'||p_operation_id::text||'.'||extension;
  insert into private.store_photo_operations(operation_id,item_id,actor_id,request,expected_image_url,path,image_url,content_type,size_bytes)
    values(p_operation_id,p_item_id,auth.uid(),payload,p_expected_image_url,object_path,
      origin||'/storage/v1/object/public/store-product-photos/'||object_path,p_content_type,p_size_bytes);
  return private.store_photo_result(p_operation_id);
end $$;

create function private.store_publish_product_photo(p_operation_id uuid) returns jsonb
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
  if product.image_url is distinct from op.expected_image_url then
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
  update public.store_products set image_url=op.image_url where item_id=op.item_id;
  update private.store_photo_operations set published_at=now() where operation_id=p_operation_id;
  return private.store_photo_result(p_operation_id);
end $$;

create function public.store_get_product_photos(p_item_ids uuid[] default null) returns jsonb
language sql stable security invoker set search_path='' as $$ select private.store_get_product_photos(p_item_ids) $$;
create function public.store_prepare_product_photo(p_operation_id uuid,p_item_id uuid,p_expected_image_url text,p_content_type text,p_size_bytes bigint) returns jsonb
language sql security invoker set search_path='' as $$ select private.store_prepare_product_photo(p_operation_id,p_item_id,p_expected_image_url,p_content_type,p_size_bytes) $$;
create function public.store_publish_product_photo(p_operation_id uuid) returns jsonb
language sql security invoker set search_path='' as $$ select private.store_publish_product_photo(p_operation_id) $$;

revoke all on function private.store_photo_authorize(),private.store_photo_upload_allowed(text),private.store_photo_result(uuid),
  private.store_get_product_photos(uuid[]),private.store_prepare_product_photo(uuid,uuid,text,text,bigint),private.store_publish_product_photo(uuid)
  from public,anon,authenticated,service_role;
grant execute on function private.store_photo_upload_allowed(text),private.store_get_product_photos(uuid[]),
  private.store_prepare_product_photo(uuid,uuid,text,text,bigint),private.store_publish_product_photo(uuid) to authenticated;
revoke all on function public.store_get_product_photos(uuid[]),public.store_prepare_product_photo(uuid,uuid,text,text,bigint),public.store_publish_product_photo(uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.store_get_product_photos(uuid[]),public.store_prepare_product_photo(uuid,uuid,text,text,bigint),public.store_publish_product_photo(uuid) to authenticated;

commit;
