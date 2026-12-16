-- STAGING ONLY. Temporary fixture changes are transaction-local and rolled back.
-- No Storage files, users, sales, payments or inventory writes.
begin;
create temporary table gs_gallery_readiness_result(result jsonb) on commit drop;
do $$
declare
  target constant text:='https://iclwvvoarpfmssntkavz.supabase.co';
  cover constant text:='https://shop.gardenerandson.com/assets/gallery-test-one.jpg';
  second constant text:='https://shop.gardenerandson.com/assets/gallery-test-two.jpg';
  person text; item uuid; actor uuid:=gen_random_uuid(); operation uuid:=gen_random_uuid();
  first_result jsonb; replay jsonb; third_result jsonb; item_metadata jsonb; listed jsonb;
  checks jsonb:='{}'; blocked boolean; col text;
begin
  if (select public_origin from private.store_photo_config where singleton) is distinct from target then
    raise exception 'This gallery verification can run only on the configured staging project';
  end if;
  select email into person from public.stewards where role in('admin','steward') order by email limit 1;
  select i.id into item from public.items i join public.store_products p on p.item_id=i.id
    where p.published and not i.archived and i.price>0 and i.scientific_name is null and i.plant_size is null
    order by i.id limit 1;
  if person is null or item is null then raise exception 'Need a staging steward and one published store fixture'; end if;
  if has_function_privilege('anon','public.store_prepare_gallery_photo(uuid,uuid,text,text,bigint,integer)','EXECUTE')
    or not has_function_privilege('authenticated','public.store_prepare_gallery_photo(uuid,uuid,text,text,bigint,integer)','EXECUTE')
    or has_function_privilege('authenticated','public.store_catalog()','EXECUTE')
    or not has_function_privilege('service_role','public.store_catalog()','EXECUTE') then
    raise exception 'Unexpected gallery execution grants';
  end if;
  foreach col in array array['image_url','image_url_2','image_url_3'] loop
    if has_column_privilege('authenticated','public.store_products',col,'UPDATE')
      or has_column_privilege('authenticated','public.store_products',col,'INSERT') then
      raise exception 'A direct image write grant bypasses publication';
    end if;
  end loop;
  checks:=checks||jsonb_build_object('rpc_and_column_permissions',true);
  update public.store_products set image_url=cover,image_url_2=null,image_url_3=null where item_id=item;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'email',person,'role','authenticated')::text,true);
  execute 'set local role authenticated';
  item_metadata:=public.store_get_product_photos(array[item])->0;
  if not (item_metadata @> jsonb_build_object('item_id',item,'eligible',true,'published',true,
      'image_url',cover,'image_url_2',null,'image_url_3',null)) then
    raise exception 'Unexpected initial photo metadata';
  end if;
  checks:=checks||jsonb_build_object('all_three_metadata_fields',true);
  blocked:=false;
  begin perform public.store_prepare_gallery_photo(gen_random_uuid(),item,null,'image/jpeg',1200,3);
    exception when sqlstate '22023' then blocked:=true; end;
  if not blocked then raise exception 'Slot 3 allowed without slot 2'; end if;
  checks:=checks||jsonb_build_object('gap_denied',true);
  first_result:=public.store_prepare_gallery_photo(operation,item,null,'image/jpeg',1200,2);
  replay:=public.store_prepare_gallery_photo(operation,item,null,'image/jpeg',1200,2);
  if replay is distinct from first_result or not (first_result @> jsonb_build_object('slot',2,'current_image_url',null,
    'expected_image_url',null,'uploaded',false,'status','prepared','product_published',true))
    or not private.store_photo_upload_allowed(first_result->>'path') then
    raise exception 'Slot 2 replay, metadata or authorization mismatch';
  end if;
  checks:=checks||jsonb_build_object('slot_two_replay_and_upload_authority',true);
  blocked:=false;
  begin perform public.store_prepare_product_photo(operation,item,null,'image/jpeg',1200);
    exception when sqlstate '22023' then blocked:=true; end;
  if not blocked then raise exception 'Reused gallery operation as a cover request'; end if;
  checks:=checks||jsonb_build_object('slot_change_on_replay_denied',true);
  blocked:=false;
  begin perform public.store_publish_product_photo(operation);
    exception when sqlstate '55000' then blocked:=true; end;
  if not blocked then raise exception 'Published without an uploaded file'; end if;
  checks:=checks||jsonb_build_object('missing_upload_denied',true);
  execute 'reset role';
  update public.store_products set image_url_2=second where item_id=item;
  execute 'set local role authenticated';
  if private.store_photo_upload_allowed(first_result->>'path') then
    raise exception 'Stale gallery upload remained authorized';
  end if;
  blocked:=false;
  begin perform public.store_publish_product_photo(operation);
    exception when sqlstate '40001' then blocked:=true; end;
  if not blocked then raise exception 'Stale publication was not rejected'; end if;
  checks:=checks||jsonb_build_object('stale_upload_and_publish_denied',true);
  third_result:=public.store_prepare_gallery_photo(gen_random_uuid(),item,null,'image/jpeg',1200,3);
  if not (third_result @> jsonb_build_object('slot',3,'current_image_url',null,'product_published',true))
    or not private.store_photo_upload_allowed(third_result->>'path') then
    raise exception 'Slot 3 preparation mismatch';
  end if;
  checks:=checks||jsonb_build_object('slot_three_prepare',true);
  execute 'reset role';
  execute 'set local role service_role';
  select p into listed from jsonb_array_elements(public.store_catalog()) p where (p->>'id')::uuid=item;
  if listed is null or listed->>'image_url' is distinct from cover
    or listed->'image_urls' is distinct from jsonb_build_array(cover,second) then
    raise exception 'Service-role catalogue did not preserve gallery order';
  end if;
  execute 'reset role';
  checks:=checks||jsonb_build_object('ordered_catalogue_and_legacy_cover',true);
  insert into gs_gallery_readiness_result values(jsonb_build_object('checks',checks,
    'passed',true,'scope','Staging SQL role simulation; no Storage API upload'));
end $$;
select result from gs_gallery_readiness_result;
rollback;
