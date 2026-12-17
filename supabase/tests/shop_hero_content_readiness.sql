-- STAGING ONLY. Exercise the real RPCs with simulated roles and roll back.
begin;
create temporary table gs_hero_content_probe(result jsonb) on commit drop;
do $$
declare
  person text; panels jsonb; covers jsonb; original jsonb; edited jsonb; saved jsonb;
  rev integer; checks jsonb:='{}'::jsonb;
begin
  if (select public_origin from private.store_photo_config where singleton)
    is distinct from 'https://iclwvvoarpfmssntkavz.supabase.co' then
    raise exception 'This check is bound to the configured staging project';
  end if;
  if not has_function_privilege('anon','public.shop_hero_content()','EXECUTE')
    or has_function_privilege('anon','public.store_publish_hero_content(text,integer,jsonb)','EXECUTE')
    or has_function_privilege('anon','private.store_publish_hero_content(text,integer,jsonb)','EXECUTE')
    or has_table_privilege('anon','private.shop_hero_content','INSERT,UPDATE,DELETE')
    or has_table_privilege('authenticated','private.shop_hero_content','INSERT,UPDATE,DELETE') then
    raise exception 'Unexpected hero content privileges';
  end if;
  checks:=checks||jsonb_build_object('staging_and_grants',true);
  select email into person from public.stewards where role in ('admin','steward') order by email limit 1;
  if person is null then raise exception 'Need an existing steward'; end if;

  execute 'set local role anon';
  panels:=public.shop_hero_content();
  covers:=public.shop_hero_photos();
  if jsonb_array_length(panels) is distinct from 3 or panels->0->>'category' is distinct from 'objects'
    or panels->1->>'category' is distinct from 'books' or panels->2->>'category' is distinct from 'tools' then
    raise exception 'Missing or incorrect public panels';
  end if;
  checks:=checks||jsonb_build_object('public_panels',true);
  rev:=(panels->0->>'revision')::integer;
  original:=(panels->0)-'category'-'revision';
  edited:=original||jsonb_build_object('title','Probe '||left(gen_random_uuid()::text,8),
    'background','#ffffff','foreground','#000000');
  execute 'reset role';

  perform set_config('request.jwt.claims',jsonb_build_object('sub',gen_random_uuid(),'email',person,'role','authenticated')::text,true);
  execute 'set local role authenticated';
  begin
    perform public.store_publish_hero_content('objects',rev,edited||'{"foreground":"#777777"}'::jsonb);
    raise exception 'Insufficient contrast accepted';
  exception when sqlstate '22023' then
    if sqlerrm<>'HERO_CONTENT_INVALID' then raise; end if;
  end;
  begin
    perform public.store_publish_hero_content('objects',rev,edited||'{"emphasis":"<i>HTML</i>"}'::jsonb);
    raise exception 'Markup accepted';
  exception when sqlstate '22023' then
    if sqlerrm<>'HERO_CONTENT_INVALID' then raise; end if;
  end;
  checks:=checks||jsonb_build_object('contrast_and_plain_text',true);
  saved:=public.store_publish_hero_content('objects',rev,edited);
  if saved is distinct from jsonb_build_array(edited||jsonb_build_object('category','objects','revision',rev+1))
    or public.store_publish_hero_content('objects',rev,edited) is distinct from saved then
    raise exception 'Unexpected save or retry result';
  end if;
  checks:=checks||jsonb_build_object('steward_save_and_retry',true);
  begin
    perform public.store_publish_hero_content('objects',rev,original);
    raise exception 'Stale revision accepted';
  exception when sqlstate '40001' then
    if sqlerrm<>'HERO_CONTENT_CONFLICT' then raise; end if;
  end;
  checks:=checks||jsonb_build_object('stale_revision_rejected',true);
  execute 'reset role';
  execute 'set local role anon';
  if public.shop_hero_content() is distinct from jsonb_set(panels,'{0}',saved->0)
    or public.shop_hero_photos() is distinct from covers then
    raise exception 'Unexpected public readback or change to another panel or cover';
  end if;
  execute 'reset role';
  checks:=checks||jsonb_build_object('public_readback_and_independent_covers',true);
  insert into gs_hero_content_probe values(jsonb_build_object('checks',checks,'passed',true));
end $$;
select result from gs_hero_content_probe;
rollback;
