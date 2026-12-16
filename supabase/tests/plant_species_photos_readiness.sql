-- STAGING ONLY. All local gallery and operation changes roll back.
-- This tests RPCs and RLS without uploading a file or creating a user.
begin;
create temporary table gs_plant_photo_probe(result jsonb) on commit drop;
do $$
declare
  target constant text:='https://iclwvvoarpfmssntkavz.supabase.co';
  species constant text:='Acacia acinacea';
  person text; actor uuid:=gen_random_uuid(); operation uuid:=gen_random_uuid();
  entry jsonb; intent jsonb; followup jsonb; before_hash text; species_key uuid;
  cover text; second text; blocked boolean; checks jsonb:='{}'::jsonb;
begin
  if (select public_origin from private.store_photo_config where singleton) is distinct from target then
    raise exception 'This check is bound to the configured staging project';
  end if;
  if not exists(select 1 from storage.buckets where id='plant-species-photos' and public
      and file_size_limit=5242880 and allowed_mime_types=array['image/jpeg']) then
    raise exception 'Plant photo bucket settings differ';
  end if;
  if (select md5(string_agg(scientific_name,E'\n' order by scientific_name collate "C"))
        from private.plant_photo_species) is distinct from 'fcd01716140522f372e1f0b2eca3c665' then
    raise exception 'Unexpected plant name set';
  end if;
  checks:=checks||jsonb_build_object('staging_origin_bucket_and_exact_fmeg_names',true);
  if has_function_privilege('anon','public.store_prepare_plant_photo(uuid,text,text,text,bigint,integer)','EXECUTE')
    or has_function_privilege('anon','public.store_get_plant_photos(text[])','EXECUTE')
    or has_function_privilege('anon','public.store_publish_plant_photo(uuid)','EXECUTE')
    or not has_function_privilege('anon','public.plant_species_gallery()','EXECUTE')
    or has_column_privilege('anon','private.plant_photo_species','species_id','SELECT')
    or has_table_privilege('anon','private.plant_photo_operations','SELECT')
    or has_table_privilege('authenticated','private.plant_photo_species','UPDATE')
    or has_table_privilege('authenticated','private.plant_photo_operations','INSERT') then
    raise exception 'Unexpected plant gallery permissions';
  end if;
  checks:=checks||jsonb_build_object('public_and_steward_grants',true);
  select md5(coalesce(jsonb_agg(to_jsonb(i) order by i.id)::text,'')) into before_hash from public.items i;
  select email into person from public.stewards where role in('admin','steward') order by email limit 1;
  select species_id into species_key from private.plant_photo_species where scientific_name=species;
  if person is null or species_key is null then raise exception 'Need an existing steward and canonical species'; end if;
  cover:=target||'/storage/v1/object/public/plant-species-photos/'||species_key::text||'/'||gen_random_uuid()::text||'.jpg';
  second:=target||'/storage/v1/object/public/plant-species-photos/'||species_key::text||'/'||gen_random_uuid()::text||'.jpg';
  update private.plant_photo_species set image_urls='{}',published=true where species_id=species_key;
  execute 'set local role anon';
  if exists(select 1 from jsonb_array_elements(public.plant_species_gallery()) p where p->>'scientific_name'=species) then
    raise exception 'Empty species exposed to public gallery';
  end if;
  execute 'reset role';
  perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'email',person,'role','authenticated')::text,true);
  execute 'set local role authenticated';
  entry:=public.store_get_plant_photos(array[species])->0;
  if entry is null or not (entry @> jsonb_build_object('species',species,'species_id',species_key,
    'eligible',true,'image_url',null,'image_url_2',null,'image_url_3',null)) then
    raise exception 'Missing or incorrect species metadata';
  end if;
  checks:=checks||jsonb_build_object('empty_private_species_and_steward_metadata',true);
  blocked:=false;
  begin perform public.store_prepare_plant_photo(gen_random_uuid(),lower(species),null,'image/jpeg',1200,1);
    exception when sqlstate '22023' then blocked:=true; end;
  if not blocked then raise exception 'Noncanonical species accepted'; end if;
  blocked:=false;
  begin perform public.store_prepare_plant_photo(gen_random_uuid(),species,null,'image/jpeg',1200,2);
    exception when sqlstate '22023' then blocked:=true; end;
  if not blocked then raise exception 'Slot gap accepted'; end if;
  checks:=checks||jsonb_build_object('exact_identity_and_no_gaps',true);
  intent:=public.store_prepare_plant_photo(operation,species,null,'image/jpeg',1200,1);
  followup:=public.store_prepare_plant_photo(operation,species,null,'image/jpeg',1200,1);
  if intent is null or followup is distinct from intent or not (intent @> jsonb_build_object(
    'slot',1,'species',species,'species_id',species_key,'bucket','plant-species-photos','uploaded',false,
    'path',species_key::text||'/'||operation::text||'.jpg','status','prepared','product_published',true))
    or private.plant_photo_upload_allowed(intent->>'path') is not true then
    raise exception 'Prepare replay, object path or upload authority invalid';
  end if;
  checks:=checks||jsonb_build_object('immutable_slot_and_replay',true);
  blocked:=false;
  begin perform public.store_publish_plant_photo(operation); exception when sqlstate '55000' then blocked:=true; end;
  if not blocked then raise exception 'Missing photo could publish'; end if;
  checks:=checks||jsonb_build_object('missing_file_denied',true);
  execute 'reset role';
  update private.plant_photo_species set image_urls=array[cover,second] where species_id=species_key;
  execute 'set local role authenticated';
  if private.plant_photo_upload_allowed(intent->>'path') then raise exception 'Stale upload authorized'; end if;
  blocked:=false;
  begin perform public.store_publish_plant_photo(operation); exception when sqlstate '40001' then blocked:=true; end;
  if not blocked then raise exception 'Stale publication not rejected'; end if;
  followup:=public.store_prepare_plant_photo(gen_random_uuid(),species,null,'image/jpeg',1200,3);
  if followup->>'slot' is distinct from '3' or private.plant_photo_upload_allowed(followup->>'path') is not true then
    raise exception 'Third slot unavailable';
  end if;
  checks:=checks||jsonb_build_object('slot_three_and_stale_publication',true);
  execute 'reset role';
  execute 'set local role anon';
  select p into entry from jsonb_array_elements(public.plant_species_gallery()) p where p->>'scientific_name'=species;
  if entry is distinct from jsonb_build_object('scientific_name',species,'image_urls',jsonb_build_array(cover,second)) then
    raise exception 'Unexpected anonymous gallery data or order';
  end if;
  checks:=checks||jsonb_build_object('public_projection_and_order',true);
  execute 'reset role';
  update private.plant_photo_species set published=false where species_id=species_key;
  execute 'set local role anon';
  if exists(select 1 from jsonb_array_elements(public.plant_species_gallery()) p where p->>'scientific_name'=species)
    or exists(select 1 from private.plant_photo_species where scientific_name=species) then
    raise exception 'Unpublished species accessible';
  end if;
  execute 'reset role';
  if (select md5(coalesce(jsonb_agg(to_jsonb(i) order by i.id)::text,'')) from public.items i) is distinct from before_hash then
    raise exception 'Inventory changed';
  end if;
  checks:=checks||jsonb_build_object('unpublished_hidden_and_inventory_unchanged',true);
  insert into gs_plant_photo_probe values(jsonb_build_object('checks',checks,'passed',true,
    'scope','Staging SQL role simulation only, no Storage API upload'));
end $$;
select result from gs_plant_photo_probe;
rollback;
