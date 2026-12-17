-- STAGING ONLY. All simulated changes roll back. No files or users are created.
begin;
create temporary table gs_hero_photo_probe(result jsonb) on commit drop;
do $$
declare
  target constant text:='https://iclwvvoarpfmssntkavz.supabase.co';
  person text; actor uuid:=gen_random_uuid(); operation uuid:=gen_random_uuid();
  entry jsonb; intent jsonb; followup jsonb; before_hash text; panel_key uuid;
  cover text; blocked boolean; checks jsonb:='{}'::jsonb;
begin
  if (select public_origin from private.store_photo_config where singleton) is distinct from target then
    raise exception 'This check is bound to the configured staging project';
  end if;
  if not exists(select 1 from storage.buckets where id='shop-hero-photos' and public
      and file_size_limit=5242880 and allowed_mime_types=array['image/jpeg']) then
    raise exception 'Shop cover bucket settings differ';
  end if;
  if (select array_agg(category order by category) from private.shop_hero_categories)
      is distinct from array['books','objects','tools'] then
    raise exception 'Unexpected cover categories';
  end if;
  checks:=checks||jsonb_build_object('staging_origin_bucket_and_categories',true);
  if has_function_privilege('anon','public.store_prepare_hero_photo(uuid,text,text,text,bigint)','EXECUTE')
    or has_function_privilege('anon','public.store_get_hero_photos(text[])','EXECUTE')
    or has_function_privilege('anon','public.store_publish_hero_photo(uuid)','EXECUTE')
    or not has_function_privilege('anon','public.shop_hero_photos()','EXECUTE')
    or has_column_privilege('anon','private.shop_hero_categories','category_id','SELECT')
    or has_table_privilege('anon','private.shop_hero_photo_operations','SELECT')
    or has_table_privilege('authenticated','private.shop_hero_categories','UPDATE')
    or has_table_privilege('authenticated','private.shop_hero_photo_operations','INSERT') then
    raise exception 'Unexpected cover permissions';
  end if;
  checks:=checks||jsonb_build_object('public_and_steward_grants',true);
  select md5(jsonb_build_array(
    (select jsonb_agg(to_jsonb(i) order by i.id) from public.items i),
    (select jsonb_agg(to_jsonb(p) order by p.item_id) from public.store_products p))::text) into before_hash;
  select email into person from public.stewards where role in('admin','steward') order by email limit 1;
  select category_id into panel_key from private.shop_hero_categories where category='objects';
  if person is null or panel_key is null then raise exception 'Need an existing steward and objects panel'; end if;
  cover:=target||'/storage/v1/object/public/shop-hero-photos/'||panel_key::text||'/'||gen_random_uuid()::text||'.jpg';
  update private.shop_hero_categories set image_url=null,published=true where category='objects';
  execute 'set local role anon';
  if exists(select 1 from jsonb_array_elements(public.shop_hero_photos()) p where p->>'category'='objects') then
    raise exception 'Empty cover exposed to public gallery';
  end if;
  execute 'reset role';
  perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'email',person,'role','authenticated')::text,true);
  execute 'set local role authenticated';
  entry:=public.store_get_hero_photos(array['objects'])->0;
  if entry is distinct from jsonb_build_object('category','objects','category_id',panel_key,
    'eligible',true,'published',true,'image_url',null) or jsonb_array_length(public.store_get_hero_photos())<>3 then
    raise exception 'Missing or incorrect cover metadata';
  end if;
  checks:=checks||jsonb_build_object('empty_cover_and_steward_metadata',true);
  blocked:=false;
  begin perform public.store_prepare_hero_photo(gen_random_uuid(),'OBJECTS',null,'image/jpeg',1200);
    exception when sqlstate '22023' then blocked:=true; end;
  if not blocked then raise exception 'Noncanonical panel accepted'; end if;
  blocked:=false;
  begin perform public.store_prepare_hero_photo(gen_random_uuid(),'books',null,'image/webp',1200);
    exception when sqlstate '22023' then blocked:=true; end;
  if not blocked then raise exception 'Wrong file type accepted'; end if;
  checks:=checks||jsonb_build_object('exact_category_and_jpeg_only',true);
  intent:=public.store_prepare_hero_photo(operation,'objects',null,'image/jpeg',1200);
  followup:=public.store_prepare_hero_photo(operation,'objects',null,'image/jpeg',1200);
  if intent is null or followup is distinct from intent or not (intent @> jsonb_build_object(
    'slot',1,'category','objects','category_id',panel_key,'bucket','shop-hero-photos','uploaded',false,
    'path',panel_key::text||'/'||operation::text||'.jpg','status','prepared','product_published',true))
    or intent->>'image_url' is distinct from target||'/storage/v1/object/public/shop-hero-photos/'||(intent->>'path')
    or private.shop_hero_photo_upload_allowed(intent->>'path') is not true then
    raise exception 'Prepare replay, object path or upload authority invalid';
  end if;
  checks:=checks||jsonb_build_object('immutable_path_and_replay',true);
  blocked:=false;
  begin perform public.store_publish_hero_photo(operation); exception when sqlstate '55000' then blocked:=true; end;
  if not blocked then raise exception 'Missing photo could publish'; end if;
  checks:=checks||jsonb_build_object('missing_file_denied',true);
  execute 'reset role';
  update private.shop_hero_categories set image_url=cover where category_id=panel_key;
  execute 'set local role authenticated';
  if private.shop_hero_photo_upload_allowed(intent->>'path') then raise exception 'Stale upload authorized'; end if;
  blocked:=false;
  begin perform public.store_publish_hero_photo(operation); exception when sqlstate '40001' then blocked:=true; end;
  if not blocked then raise exception 'Stale publication not rejected'; end if;
  followup:=public.store_prepare_hero_photo(gen_random_uuid(),'objects',cover,'image/jpeg',1200);
  if followup->>'current_image_url' is distinct from cover or private.shop_hero_photo_upload_allowed(followup->>'path') is not true then
    raise exception 'Replacement cover unavailable';
  end if;
  checks:=checks||jsonb_build_object('replacement_and_stale_publication',true);
  execute 'reset role';
  execute 'set local role anon';
  select p into entry from jsonb_array_elements(public.shop_hero_photos()) p where p->>'category'='objects';
  if entry is distinct from jsonb_build_object('category','objects','image_url',cover) then
    raise exception 'Unexpected anonymous cover data';
  end if;
  checks:=checks||jsonb_build_object('public_projection',true);
  execute 'reset role';
  update private.shop_hero_categories set published=false where category_id=panel_key;
  execute 'set local role anon';
  if exists(select 1 from jsonb_array_elements(public.shop_hero_photos()) p where p->>'category'='objects')
    or exists(select 1 from private.shop_hero_categories where category='objects') then
    raise exception 'Unpublished cover accessible';
  end if;
  execute 'reset role';
  if md5(jsonb_build_array(
    (select jsonb_agg(to_jsonb(i) order by i.id) from public.items i),
    (select jsonb_agg(to_jsonb(p) order by p.item_id) from public.store_products p))::text) is distinct from before_hash then
    raise exception 'Inventory or product photos changed';
  end if;
  checks:=checks||jsonb_build_object('unpublished_hidden_and_products_unchanged',true);
  insert into gs_hero_photo_probe values(jsonb_build_object('checks',checks,'passed',true,
    'scope','Staging SQL role simulation only, no Storage API upload'));
end $$;
select result from gs_hero_photo_probe;
rollback;
