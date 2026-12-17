-- Independent covers for the three shop homepage panels. Empty and hidden
-- panels use the shop's static fallback. No stock, product or plant edits.
begin;

create table private.shop_hero_categories (
  category_id uuid primary key default gen_random_uuid(),
  category text collate "C" not null unique check(category in ('objects','books','tools')),
  published boolean not null default true,
  image_url text
);
alter table private.shop_hero_categories enable row level security;
revoke all on private.shop_hero_categories from public,anon,authenticated,service_role;
-- The public invoker can project only visible covers, without editor IDs.
grant select(category,image_url,published) on private.shop_hero_categories to anon,authenticated;
create policy shop_hero_photos_published on private.shop_hero_categories for select to anon,authenticated
  using (published and image_url is not null);
insert into private.shop_hero_categories(category) values ('objects'),('books'),('tools');

create table private.shop_hero_photo_operations (
  operation_id uuid primary key,
  category_id uuid not null references private.shop_hero_categories(category_id),
  actor_id uuid not null,
  expected_image_url text,
  path text not null unique,
  image_url text not null,
  size_bytes bigint not null check(size_bytes between 1 and 5242880),
  created_at timestamptz not null default now(),
  published_at timestamptz
);
create index shop_hero_photo_operations_category on private.shop_hero_photo_operations(category_id,created_at);
alter table private.shop_hero_photo_operations enable row level security;
revoke all on private.shop_hero_photo_operations from public,anon,authenticated,service_role;

-- A conflicting bucket ID fails the migration to protect the object policy.
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
  values('shop-hero-photos','shop-hero-photos',true,5242880,array['image/jpeg']);

create function public.shop_hero_photos() returns jsonb
language sql stable security invoker set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object('category',category,'image_url',image_url)
    order by array_position(array['objects','books','tools'],category)),'[]'::jsonb) from private.shop_hero_categories
    where published and image_url is not null;
$$;
revoke all on function public.shop_hero_photos() from public,anon,authenticated,service_role;
grant execute on function public.shop_hero_photos() to anon,authenticated;

create function private.shop_hero_photo_upload_allowed(p_path text) returns boolean
language sql stable security definer set search_path='' as $$
  select auth.uid() is not null and public.is_steward()
    and exists(select 1 from public.stewards s where s.email=lower(coalesce(auth.jwt()->>'email','')) and s.role in ('admin','steward'))
    and exists(
      select 1 from private.shop_hero_photo_operations o
      join private.shop_hero_categories s on s.category_id=o.category_id
      where o.path=p_path and o.actor_id=auth.uid() and o.published_at is null
        and s.published and s.image_url is not distinct from o.expected_image_url
    );
$$;
revoke all on function private.shop_hero_photo_upload_allowed(text) from public,anon,authenticated,service_role;
grant execute on function private.shop_hero_photo_upload_allowed(text) to authenticated;

create policy shop_hero_photo_insert_guard on storage.objects as restrictive for insert to authenticated
  with check(bucket_id <> 'shop-hero-photos' or private.shop_hero_photo_upload_allowed(name));
create policy shop_hero_photo_insert on storage.objects for insert to authenticated
  with check(bucket_id='shop-hero-photos' and private.shop_hero_photo_upload_allowed(name));
create policy shop_hero_photo_no_update on storage.objects as restrictive for update to authenticated,anon
  using(bucket_id <> 'shop-hero-photos') with check(bucket_id <> 'shop-hero-photos');
create policy shop_hero_photo_no_delete on storage.objects as restrictive for delete to authenticated,anon
  using(bucket_id <> 'shop-hero-photos');
create policy shop_hero_photo_anon_no_insert on storage.objects as restrictive for insert to anon
  with check(bucket_id <> 'shop-hero-photos');

create function private.shop_hero_photo_result(p_operation_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object(
    'operation_id',o.operation_id,'category',s.category,'category_id',o.category_id,'slot',1,
    'bucket','shop-hero-photos','path',o.path,'content_type','image/jpeg',
    'size_bytes',o.size_bytes,'max_bytes',5242880,'expected_image_url',o.expected_image_url,
    'image_url',o.image_url,'current_image_url',s.image_url,
    'uploaded',exists(select 1 from storage.objects f where f.bucket_id='shop-hero-photos' and f.name=o.path
      and f.archived_at is null and not coalesce(f.is_delete_marker,false)),
    'status',case when o.published_at is null then 'prepared' else 'published' end,
    'product_published',s.published
  ) from private.shop_hero_photo_operations o join private.shop_hero_categories s on s.category_id=o.category_id
    where o.operation_id=p_operation_id;
$$;
revoke all on function private.shop_hero_photo_result(uuid) from public,anon,authenticated,service_role;

create function private.store_get_hero_photos(p_categories text[]) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
  perform private.store_photo_authorize();
  if p_categories is not null and (cardinality(p_categories) not between 1 and 3 or array_ndims(p_categories)<>1
    or exists(select 1 from unnest(p_categories) k where k is null or k collate "C" not in ('objects','books','tools'))) then
    raise exception 'Choose objects, books or tools' using errcode='22023';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'category',category,'category_id',category_id,'published',published,'eligible',published,'image_url',image_url
  ) order by array_position(array['objects','books','tools'],category)),'[]'::jsonb) into result
  from private.shop_hero_categories where p_categories is null or category=any(p_categories);
  return result;
end $$;

create function private.store_prepare_hero_photo(
  p_operation_id uuid,p_category text,p_expected_image_url text,p_content_type text,p_size_bytes bigint
) returns jsonb language plpgsql security definer set search_path='' as $$
declare op private.shop_hero_photo_operations; panel private.shop_hero_categories; origin text; object_path text;
begin
  perform private.store_photo_authorize();
  if p_operation_id is null or p_category is null or p_category collate "C" not in ('objects','books','tools')
    or p_content_type is distinct from 'image/jpeg' or p_size_bytes is null or p_size_bytes not between 1 and 5242880
    or length(p_expected_image_url)>2048 then
    raise exception 'Choose a shop panel and a JPEG up to 5 MiB' using errcode='22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('shop-hero-photo:'||p_operation_id::text,0));
  select * into op from private.shop_hero_photo_operations where operation_id=p_operation_id;
  if found then
    if op.actor_id<>auth.uid() or op.expected_image_url is distinct from p_expected_image_url
      or op.size_bytes<>p_size_bytes or not exists(select 1 from private.shop_hero_categories s
        where s.category_id=op.category_id and s.category=p_category) then
      raise exception 'This photo operation belongs to a different request' using errcode='22023';
    end if;
    return private.shop_hero_photo_result(p_operation_id);
  end if;
  select public_origin into origin from private.store_photo_config where singleton;
  if origin is null then raise exception 'Photo uploads are not configured yet' using errcode='55000'; end if;
  select * into panel from private.shop_hero_categories where category=p_category for update;
  if not found or not panel.published then
    raise exception 'Choose a published shop panel' using errcode='22023';
  end if;
  if panel.image_url is distinct from p_expected_image_url then
    raise exception 'The shop cover changed. Refresh before replacing it' using errcode='40001';
  end if;
  object_path:=panel.category_id::text||'/'||p_operation_id::text||'.jpg';
  insert into private.shop_hero_photo_operations(operation_id,category_id,actor_id,expected_image_url,path,image_url,size_bytes)
    values(p_operation_id,panel.category_id,auth.uid(),p_expected_image_url,object_path,
      origin||'/storage/v1/object/public/shop-hero-photos/'||object_path,p_size_bytes);
  return private.shop_hero_photo_result(p_operation_id);
end $$;

create function private.store_publish_hero_photo(p_operation_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare op private.shop_hero_photo_operations; panel private.shop_hero_categories; object storage.objects;
begin
  perform private.store_photo_authorize();
  if p_operation_id is null then raise exception 'A photo operation is required' using errcode='22023'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('shop-hero-photo:'||p_operation_id::text,0));
  select * into op from private.shop_hero_photo_operations where operation_id=p_operation_id;
  if not found or op.actor_id<>auth.uid() then raise exception 'Photo operation not found' using errcode='42501'; end if;
  if op.published_at is not null then return private.shop_hero_photo_result(p_operation_id); end if;
  select * into panel from private.shop_hero_categories where category_id=op.category_id for update;
  if not found or not panel.published then raise exception 'Choose a published shop panel' using errcode='22023'; end if;
  if panel.image_url is distinct from op.expected_image_url then
    raise exception 'The shop cover changed. Refresh before replacing it' using errcode='40001';
  end if;
  select * into object from storage.objects where bucket_id='shop-hero-photos' and name=op.path
    and archived_at is null and not coalesce(is_delete_marker,false) for share;
  if not found then raise exception 'The photo upload is incomplete. Retry this operation' using errcode='55000'; end if;
  if object.owner_id is distinct from op.actor_id::text or object.metadata->>'mimetype' is distinct from 'image/jpeg'
    or coalesce(object.metadata->>'size','') !~ '^[0-9]+$' then
    raise exception 'The uploaded file does not match this photo operation' using errcode='22023';
  end if;
  if (object.metadata->>'size')::numeric<>op.size_bytes then
    raise exception 'The uploaded file size does not match this photo operation' using errcode='22023';
  end if;
  update private.shop_hero_categories set image_url=op.image_url where category_id=op.category_id;
  update private.shop_hero_photo_operations set published_at=now() where operation_id=p_operation_id;
  return private.shop_hero_photo_result(p_operation_id);
end $$;

create function public.store_get_hero_photos(p_categories text[] default null) returns jsonb
language sql stable security invoker set search_path='' as $$ select private.store_get_hero_photos(p_categories) $$;
create function public.store_prepare_hero_photo(
  p_operation_id uuid,p_category text,p_expected_image_url text,p_content_type text,p_size_bytes bigint
) returns jsonb language sql security invoker set search_path='' as $$
  select private.store_prepare_hero_photo(p_operation_id,p_category,p_expected_image_url,p_content_type,p_size_bytes)
$$;
create function public.store_publish_hero_photo(p_operation_id uuid) returns jsonb
language sql security invoker set search_path='' as $$ select private.store_publish_hero_photo(p_operation_id) $$;

revoke all on function private.store_get_hero_photos(text[]),private.store_prepare_hero_photo(uuid,text,text,text,bigint),
  private.store_publish_hero_photo(uuid),public.store_get_hero_photos(text[]),
  public.store_prepare_hero_photo(uuid,text,text,text,bigint),public.store_publish_hero_photo(uuid)
  from public,anon,authenticated,service_role;
grant execute on function private.store_get_hero_photos(text[]),private.store_prepare_hero_photo(uuid,text,text,text,bigint),
  private.store_publish_hero_photo(uuid),public.store_get_hero_photos(text[]),
  public.store_prepare_hero_photo(uuid,text,text,text,bigint),public.store_publish_hero_photo(uuid)
  to authenticated;

commit;
