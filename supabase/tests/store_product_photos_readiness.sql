-- STAGING ONLY. Rolled-back role/prepare probes; never inserts a Storage object.
-- Requires the migration and a staging public_origin binding. No real JWT, file,
-- price, stock, order, payment or customer is created or changed.
begin;
create temporary table gs_photo_readiness_result(result jsonb) on commit drop;
do $$
declare target constant text:='https://iclwvvoarpfmssntkavz.supabase.co';
  person text; item uuid; before_url text; operation uuid:=gen_random_uuid(); actor uuid:=gen_random_uuid();
  first_result jsonb; replay jsonb; missing_result jsonb; baseline text; after_state text;
  checked integer:=0; blocked boolean; checks jsonb:='{}';
begin
  if (select public_origin from private.store_photo_config where singleton) is distinct from target then
    raise exception 'This verification is bound to the configured staging project only';
  end if;
  if not exists(select 1 from storage.buckets where id='store-product-photos' and public
    and file_size_limit=5242880 and allowed_mime_types=array['image/jpeg','image/png','image/webp']) then
    raise exception 'Photo bucket restrictions differ';
  end if;
  checks:=checks||jsonb_build_object('staging_origin_and_bucket',true);
  select md5(coalesce(jsonb_agg(to_jsonb(i) order by id)::text,'')) into baseline from public.items i;
  select email into person from public.stewards where role in('admin','steward') order by email limit 1;
  select i.id,p.image_url into item,before_url from public.items i join public.store_products p on p.item_id=i.id
    where p.published and not i.archived and i.scientific_name is null and i.plant_size is null order by i.id limit 1;
  if person is null or item is null then raise exception 'Need one staging steward and published non-plant fixture'; end if;
  if has_function_privilege('anon','public.store_prepare_product_photo(uuid,uuid,text,text,bigint)','EXECUTE')
    or has_function_privilege('anon','public.store_publish_product_photo(uuid)','EXECUTE')
    or has_function_privilege('anon','public.store_get_product_photos(uuid[])','EXECUTE') then
    raise exception 'Anonymous photo RPC grant';
  end if;
  checks:=checks||jsonb_build_object('anonymous_rpcs_denied',true);
  if has_column_privilege('authenticated','public.store_products','image_url','UPDATE')
    or has_column_privilege('authenticated','public.store_products','image_url','INSERT')
    or has_table_privilege('authenticated','public.store_products','DELETE') then
    raise exception 'Direct photo bypass grant';
  end if;
  checks:=checks||jsonb_build_object('direct_image_write_and_delete_denied',true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'email',person,'role','authenticated')::text,true);
  execute 'set local role authenticated';
  first_result:=public.store_prepare_product_photo(operation,item,before_url,'image/jpeg',1200);
  replay:=public.store_prepare_product_photo(operation,item,before_url,'image/jpeg',1200);
  if first_result<>replay or first_result->>'status'<>'prepared' or (first_result->>'uploaded')::boolean then
    raise exception 'Prepare replay or initial status differs';
  end if;
  if first_result->>'path'<>item::text||'/'||operation::text||'.jpg'
    or first_result->>'image_url'<>target||'/storage/v1/object/public/store-product-photos/'||(first_result->>'path') then
    raise exception 'Photo path/origin not bound';
  end if;
  checks:=checks||jsonb_build_object('prepare_frozen_path_and_replay',true);
  missing_result:=public.store_get_product_photos(array[gen_random_uuid()]);
  if jsonb_array_length(missing_result)<>1 or (missing_result->0->>'eligible')::boolean
    or (missing_result->0->>'published')::boolean or missing_result->0->>'image_url' is not null then
    raise exception 'Missing item metadata differs';
  end if;
  checks:=checks||jsonb_build_object('missing_item_metadata_fails_closed',true);
  blocked:=false;
  begin perform public.store_publish_product_photo(operation); exception when sqlstate '55000' then blocked:=true; end;
  if not blocked then raise exception 'Missing object could publish'; end if;
  checks:=checks||jsonb_build_object('missing_upload_cannot_publish',true);
  blocked:=false;
  begin perform public.store_prepare_product_photo(operation,item,before_url,'image/jpeg',1201); exception when sqlstate '22023' then blocked:=true; end;
  if not blocked then raise exception 'Changed operation payload allowed'; end if;
  checks:=checks||jsonb_build_object('operation_payload_reuse_denied',true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'email','photo-nonsteward@example.invalid','role','authenticated','user_metadata',jsonb_build_object('role','admin','email',person))::text,true);
  blocked:=false;
  begin perform public.store_prepare_product_photo(gen_random_uuid(),item,before_url,'image/jpeg',1200); exception when sqlstate '42501' then blocked:=true; end;
  if not blocked then raise exception 'User metadata granted photo access'; end if;
  checks:=checks||jsonb_build_object('nonsteward_metadata_cannot_grant_access',true);
  execute 'reset role';
  select md5(coalesce(jsonb_agg(to_jsonb(i) order by id)::text,'')) into after_state from public.items i;
  if baseline<>after_state or (select image_url from public.store_products where item_id=item) is distinct from before_url then
    raise exception 'Inventory or published photo changed';
  end if;
  checks:=checks||jsonb_build_object('inventory_and_image_unchanged',true);
  insert into gs_photo_readiness_result values(jsonb_build_object('checks',checks,'passed',true,'scope','staging SQL role simulation; no Storage API upload'));
end $$;
select result from gs_photo_readiness_result;
rollback;
