-- Plants of Place. One ordered gallery per exact FMEG scientific name.
-- Depends on the shop's steward authorization and bound Supabase origin only.
-- An empty species gallery is invisible to public readers. No item, price,
-- stock, online order or shop gallery is created or changed.
begin;

create table private.plant_photo_species (
  species_id uuid primary key default gen_random_uuid(),
  scientific_name text collate "C" not null unique check(length(scientific_name) between 1 and 300),
  published boolean not null default true,
  image_urls text[] not null default '{}' check (
    cardinality(image_urls)<=3 and (cardinality(image_urls)=0 or
      (array_ndims(image_urls)=1 and array_lower(image_urls,1)=1 and array_position(image_urls,null) is null))
  )
);
alter table private.plant_photo_species enable row level security;
revoke all on private.plant_photo_species from public,anon,authenticated,service_role;
-- Column grants plus RLS allow the public RPC to remain SECURITY INVOKER.
-- The UUID and unpublished rows stay inaccessible. Only published=true rows
-- can ever pass the policy, and the RPC projects just names and photo URLs.
grant select(scientific_name,image_urls,published) on private.plant_photo_species to anon,authenticated;
create policy plant_photos_published on private.plant_photo_species for select to anon,authenticated
  using (published and cardinality(image_urls)>0);

-- Source: Counter data/fmeg-species.json, tinyforests/super-barnacle/curated-plants.json
-- commit 2a47c9a7c8218b6a99910695172511d42d4ad33e. Exact match to the 340 active Counter
-- scientific names on 17 Dec 2026 (680 variants). Do not infer taxa from editable
-- product names or common names. Future catalogue additions need an explicit seed.
insert into private.plant_photo_species(scientific_name) values
  ('Acacia acinacea'),
  ('Acacia aculeatissima'),
  ('Acacia dealbata'),
  ('Acacia implexa'),
  ('Acacia longifolia var. sophorae'),
  ('Acacia mearnsii'),
  ('Acacia melanoxylon'),
  ('Acacia myrtifolia'),
  ('Acacia paradoxa'),
  ('Acacia pycnantha'),
  ('Acacia retinodes'),
  ('Acacia sophorae'),
  ('Acacia stricta'),
  ('Acacia verniciflua'),
  ('Acacia verticillata'),
  ('Acaena novae-zelandiae'),
  ('Acrotriche serrulata'),
  ('Adiantum aethiopicum'),
  ('Allocasuarina littoralis'),
  ('Allocasuarina luehmannii'),
  ('Allocasuarina verticillata'),
  ('Alyxia buxifolia'),
  ('Amperea xiphoclada var. xiphoclada'),
  ('Apium prostratum ssp. prostratum'),
  ('Arthropodium strictum'),
  ('Arthropodium strictum s.l.'),
  ('Astroloma humifusum'),
  ('Atriplex cinerea'),
  ('Atriplex semibaccata'),
  ('Australopyrum pectinatum'),
  ('Austrocynoglossum latifolium'),
  ('Austrodanthonia caespitosa'),
  ('Austrodanthonia geniculata'),
  ('Austrodanthonia racemosa'),
  ('Austrodanthonia setacea'),
  ('Austrodanthonia setacea var. setacea'),
  ('Austrostipa bigeniculata'),
  ('Austrostipa mollis'),
  ('Austrostipa muelleri'),
  ('Austrostipa rudis'),
  ('Austrostipa spp.'),
  ('Austrostipa stipoides'),
  ('Azolla filiculoides'),
  ('Banksia integrifolia'),
  ('Banksia marginata'),
  ('Baumea articulata'),
  ('Bedfordia arborescens'),
  ('Billardiera scandens'),
  ('Billardiera scandens var. scandens'),
  ('Blechnum cartilagineum'),
  ('Blechnum nudum'),
  ('Blechnum wattsii'),
  ('Boronia nana var. nana'),
  ('Bossiaea prostrata'),
  ('Brachyscome multifida'),
  ('Bulbine bulbosa'),
  ('Burchardia umbellata'),
  ('Bursaria spinosa'),
  ('Bursaria spinosa ssp. spinosa'),
  ('Callistemon sieberi'),
  ('Calocephalus lacteus'),
  ('Calystegia sepium subsp. roseata'),
  ('Calystegia soldanella'),
  ('Carex appressa'),
  ('Carex breviculmis'),
  ('Carex gaudichaudiana'),
  ('Carpobrotus rossii'),
  ('Cassinia aculeata'),
  ('Cassinia arcuata'),
  ('Cassinia longifolia'),
  ('Cassytha glabella'),
  ('Cassytha pubescens s.s.'),
  ('Centella cordifolia'),
  ('Centrolepis strigosa ssp. strigosa'),
  ('Chrysocephalum apiculatum'),
  ('Chrysocephalum semipapposum'),
  ('Clematis aristata'),
  ('Clematis microphylla'),
  ('Comesperma volubile'),
  ('Convolvulus angustissimus'),
  ('Coprosma quadrifida'),
  ('Correa alba'),
  ('Correa reflexa'),
  ('Crassula helmsii'),
  ('Cyathea australis'),
  ('Cyperus lucidus'),
  ('Daviesia latifolia'),
  ('Daviesia leptophylla'),
  ('Deyeuxia quadriseta'),
  ('Dianella longifolia'),
  ('Dianella revoluta'),
  ('Dianella revoluta s.l.'),
  ('Dianella revoluta s.s.'),
  ('Dianella tasmanica'),
  ('Dichelachne rara'),
  ('Dichondra repens'),
  ('Dicksonia antarctica'),
  ('Dillwynia cinerascens s.l.'),
  ('Dillwynia glaberrima'),
  ('Dillwynia sericea'),
  ('Dipodium punctatum s.l.'),
  ('Disphyma crassifolium'),
  ('Distichlis distichophylla'),
  ('Dodonaea viscosa'),
  ('Drosera peltata ssp. auriculata'),
  ('Drosera whittakeri ssp. aberrans'),
  ('Einadia nutans'),
  ('Eleocharis acuta'),
  ('Empodisma minus'),
  ('Enchylaena tomentosa'),
  ('Epacris impressa'),
  ('Epacris microphylla'),
  ('Epilobium billardierianum'),
  ('Eucalyptus baxteri'),
  ('Eucalyptus baxteri s.s.'),
  ('Eucalyptus camaldulensis'),
  ('Eucalyptus cephalocarpa s.l.'),
  ('Eucalyptus cephalocarpa s.s.'),
  ('Eucalyptus cypellocarpa'),
  ('Eucalyptus delegatensis'),
  ('Eucalyptus dives'),
  ('Eucalyptus goniocalyx s.l.'),
  ('Eucalyptus leucoxylon'),
  ('Eucalyptus macrorhyncha'),
  ('Eucalyptus melliodora'),
  ('Eucalyptus microcarpa'),
  ('Eucalyptus obliqua'),
  ('Eucalyptus ovata'),
  ('Eucalyptus polyanthemos'),
  ('Eucalyptus radiata'),
  ('Eucalyptus radiata s.l.'),
  ('Eucalyptus radiata ssp. radiata'),
  ('Eucalyptus regnans'),
  ('Eucalyptus rubida'),
  ('Eucalyptus tereticornis ssp. mediana'),
  ('Eucalyptus tricarpa'),
  ('Eucalyptus viminalis'),
  ('Eucalyptus viminalis ssp. pryoriana'),
  ('Eucalyptus viminalis ssp. viminalis'),
  ('Eucalyptus viminalis subsp. pryoriana'),
  ('Eucalyptus willisii'),
  ('Euchiton collinus s.s.'),
  ('Exocarpos cupressiformis'),
  ('Ficinia nodosa'),
  ('Gahnia clarkei'),
  ('Gahnia filum'),
  ('Gahnia radula'),
  ('Gahnia sieberiana'),
  ('Gahnia trifida'),
  ('Galium australe'),
  ('Glycine clandestina'),
  ('Gompholobium ecostatum'),
  ('Gonocarpus tetragynus'),
  ('Goodenia geniculata'),
  ('Goodenia lanata'),
  ('Goodenia ovata'),
  ('Gratiola peruviana'),
  ('Grevillea alpina'),
  ('Gymnoschoenus sphaerocephalus'),
  ('Hakea rostrata'),
  ('Haloragis brownii'),
  ('Hardenbergia violacea'),
  ('Helichrysum scorpioides'),
  ('Hibbertia fasciculata var. prostrata'),
  ('Hibbertia obtusifolia'),
  ('Hibbertia riparia'),
  ('Hibbertia stricta s.l.'),
  ('Histiopteris incisa'),
  ('Hovea heterophylla'),
  ('Hydrocotyle hirta'),
  ('Hydrocotyle laxiflora'),
  ('Hydrocotyle pterocarpa'),
  ('Hydrocotyle sibthorpioides'),
  ('Hydrocotyle verticillata'),
  ('Hymenanthera dentata'),
  ('Hymenanthera dentata s.l.'),
  ('Hypericum gramineum'),
  ('Hypolaena fastigiata'),
  ('Imperata cylindrica'),
  ('Indigofera australis'),
  ('Isolepis inundata'),
  ('Isolepis marginata'),
  ('Isolepis nodosa'),
  ('Isopogon ceratophyllus'),
  ('Joycea pallida'),
  ('Juncus amabilis'),
  ('Juncus holoschoenus'),
  ('Juncus kraussii'),
  ('Juncus pallidus'),
  ('Juncus procerus'),
  ('Kennedia prostrata'),
  ('Kunzea ericoides'),
  ('Lachnagrostis filiformis var. filiformis'),
  ('Lagenophora stipitata'),
  ('Lemna disperma'),
  ('Lepidosperma canescens'),
  ('Lepidosperma elatius'),
  ('Lepidosperma filiforme'),
  ('Lepidosperma laterale'),
  ('Lepidosperma laterale var. laterale'),
  ('Lepidosperma laterale var. majus'),
  ('Lepidosperma longitudinale'),
  ('Lepidosperma semiteres'),
  ('Leptinella reptans s.l.'),
  ('Leptorhynchos squamatus'),
  ('Leptorhynchos tenuifolius'),
  ('Leptospermum continentale'),
  ('Leptospermum laevigatum'),
  ('Leptospermum lanigerum'),
  ('Leptospermum myrsinoides'),
  ('Leucochrysum albicans'),
  ('Leucophyta brownii'),
  ('Leucopogon australis'),
  ('Leucopogon parviflorus'),
  ('Leucopogon virgatus'),
  ('Lindsaea linearis'),
  ('Lobelia anceps'),
  ('Lobelia pedunculata s.l.'),
  ('Lobelia pratioides'),
  ('Lomandra filiformis'),
  ('Lomandra longifolia'),
  ('Lomandra nana'),
  ('Lomandra sororia'),
  ('Lycopodium deuterodensum'),
  ('Lycopus australis'),
  ('Lythrum salicaria'),
  ('Mazus pumilio'),
  ('Melaleuca ericifolia'),
  ('Melaleuca squarrosa'),
  ('Mentha australis'),
  ('Microlaena stipoides'),
  ('Microlaena stipoides var. stipoides'),
  ('Mimulus repens'),
  ('Monotoca scoparia'),
  ('Myoporum insulare'),
  ('Myoporum petiolatum'),
  ('Myriophyllum crispatum'),
  ('Nertera granadensis'),
  ('Notelaea ligustrina'),
  ('Olearia argophylla'),
  ('Olearia lirata'),
  ('Olearia teretifolia'),
  ('Opercularia varia'),
  ('Oxalis exilis'),
  ('Oxalis perennans'),
  ('Ozothamnus ferrugineus'),
  ('Ozothamnus turbinatus'),
  ('Pelargonium australe'),
  ('Persicaria decipiens'),
  ('Persicaria praetermissa'),
  ('Persicaria subsessilis'),
  ('Phragmites australis'),
  ('Phyllanthus hirtellus'),
  ('Pimelea humilis'),
  ('Platylobium obtusangulum'),
  ('Poa australis spp. agg.'),
  ('Poa clelandii'),
  ('Poa ensiformis'),
  ('Poa helmsii'),
  ('Poa labillardierei'),
  ('Poa morrisii'),
  ('Poa poiformis'),
  ('Poa sieberiana'),
  ('Poa sieberiana var. sieberiana'),
  ('Poa tenera'),
  ('Polystichum proliferum'),
  ('Pomaderris aspera'),
  ('Pomaderris racemosa'),
  ('Poranthera microphylla'),
  ('Prostanthera lasianthos'),
  ('Pteridium esculentum'),
  ('Pterostylis longifolia s.l.'),
  ('Pultenaea daphnoides'),
  ('Pultenaea humilis'),
  ('Ranunculus lappaceus'),
  ('Rhagodia candolleana'),
  ('Rhagodia candolleana ssp. candolleana'),
  ('Rubus parvifolius'),
  ('Rumex brownii'),
  ('Sambucus gaudichaudiana'),
  ('Samolus repens'),
  ('Sarcocornia quinqueflora'),
  ('Schoenoplectus tabernaemontani'),
  ('Schoenus apogon'),
  ('Schoenus breviculmis'),
  ('Schoenus lepidosperma'),
  ('Sebaea albidiflora'),
  ('Selaginella uliginosa'),
  ('Selliera radicans'),
  ('Senecio glomeratus'),
  ('Senecio lautus'),
  ('Senecio linearifolius'),
  ('Senecio minimus'),
  ('Senecio quadridentatus'),
  ('Senecio sp. aff. tenuiflorus'),
  ('Senecio tenuiflorus'),
  ('Solanum aviculare'),
  ('Solenogyne dominii'),
  ('Spinifex sericeus'),
  ('Sporobolus virginicus'),
  ('Spyridium parvifolium'),
  ('Stackhousia monogyna'),
  ('Stellaria angustifolia'),
  ('Stellaria flaccida'),
  ('Stellaria pungens'),
  ('Stylidium graminifolium'),
  ('Stylidium graminifolium s.l.'),
  ('Stylidium graminifolium s.s.'),
  ('Suaeda australis'),
  ('Tecticornia arbuscula'),
  ('Tecticornia pergranulata'),
  ('Tetragonia implexicoma'),
  ('Tetrarrhena distichophylla'),
  ('Tetratheca ciliata'),
  ('Tetratheca labillardierei'),
  ('Themeda triandra'),
  ('Tricoryne elatior'),
  ('Triglochin procerum'),
  ('Triglochin procerum s.l.'),
  ('Triglochin striata'),
  ('Triglochin striatum'),
  ('Urtica incisa'),
  ('Utricularia tenella'),
  ('Veronica gracilis'),
  ('Veronica plebeia'),
  ('Viminaria juncea'),
  ('Viola cleistogamoides'),
  ('Viola hederacea'),
  ('Vittadinia cervicularis'),
  ('Wahlenbergia gracilis s.l.'),
  ('Wahlenbergia gracilis s.s.'),
  ('Wahlenbergia spp.'),
  ('Wahlenbergia stricta'),
  ('Wilsonia backhousei'),
  ('Wurmbea dioica'),
  ('Xanthorrhoea australis'),
  ('Xanthorrhoea minor ssp. lutea'),
  ('Xanthosia dissecta s.l.'),
  ('Xanthosia pusilla spp. agg.'),
  ('Xerochrysum spp.');

create table private.plant_photo_operations (
  operation_id uuid primary key,
  species_id uuid not null references private.plant_photo_species(species_id),
  actor_id uuid not null,
  slot smallint not null check(slot between 1 and 3),
  expected_image_url text,
  path text not null unique,
  image_url text not null,
  size_bytes bigint not null check(size_bytes between 1 and 5242880),
  created_at timestamptz not null default now(),
  published_at timestamptz
);
create index plant_photo_operations_species on private.plant_photo_operations(species_id,created_at);
alter table private.plant_photo_operations enable row level security;
revoke all on private.plant_photo_operations from public,anon,authenticated,service_role;

-- Fail on a conflicting bucket ID rather than accepting unknown bucket settings.
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
  values('plant-species-photos','plant-species-photos',true,5242880,array['image/jpeg']);

create function public.plant_species_gallery() returns jsonb
language sql stable security invoker set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object('scientific_name',scientific_name,'image_urls',image_urls)
    order by scientific_name),'[]'::jsonb) from private.plant_photo_species
    where published and cardinality(image_urls)>0;
$$;
revoke all on function public.plant_species_gallery() from public,anon,authenticated,service_role;
grant execute on function public.plant_species_gallery() to anon,authenticated;

create function private.plant_photo_upload_allowed(p_path text) returns boolean
language sql stable security definer set search_path='' as $$
  select auth.uid() is not null and public.is_steward()
    and exists(select 1 from public.stewards s where s.email=lower(coalesce(auth.jwt()->>'email','')) and s.role in ('admin','steward'))
    and exists(
      select 1 from private.plant_photo_operations o
      join private.plant_photo_species s on s.species_id=o.species_id
      where o.path=p_path and o.actor_id=auth.uid() and o.published_at is null
        and s.published and o.slot<=cardinality(s.image_urls)+1
        and s.image_urls[o.slot] is not distinct from o.expected_image_url
    );
$$;
revoke all on function private.plant_photo_upload_allowed(text) from public,anon,authenticated,service_role;
grant execute on function private.plant_photo_upload_allowed(text) to authenticated;

create policy plant_photo_insert_guard on storage.objects as restrictive for insert to authenticated
  with check(bucket_id <> 'plant-species-photos' or private.plant_photo_upload_allowed(name));
create policy plant_photo_insert on storage.objects for insert to authenticated
  with check(bucket_id='plant-species-photos' and private.plant_photo_upload_allowed(name));
create policy plant_photo_no_update on storage.objects as restrictive for update to authenticated,anon
  using(bucket_id <> 'plant-species-photos') with check(bucket_id <> 'plant-species-photos');
create policy plant_photo_no_delete on storage.objects as restrictive for delete to authenticated,anon
  using(bucket_id <> 'plant-species-photos');
create policy plant_photo_anon_no_insert on storage.objects as restrictive for insert to anon
  with check(bucket_id <> 'plant-species-photos');

create function private.plant_photo_result(p_operation_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object(
    'operation_id',o.operation_id,'species',s.scientific_name,'species_id',o.species_id,'slot',o.slot,
    'bucket','plant-species-photos','path',o.path,'content_type','image/jpeg',
    'size_bytes',o.size_bytes,'max_bytes',5242880,'expected_image_url',o.expected_image_url,
    'image_url',o.image_url,'current_image_url',s.image_urls[o.slot],
    'uploaded',exists(select 1 from storage.objects f where f.bucket_id='plant-species-photos' and f.name=o.path
      and f.archived_at is null and not coalesce(f.is_delete_marker,false)),
    'status',case when o.published_at is null then 'prepared' else 'published' end,
    'product_published',s.published
  ) from private.plant_photo_operations o join private.plant_photo_species s on s.species_id=o.species_id
    where o.operation_id=p_operation_id;
$$;
revoke all on function private.plant_photo_result(uuid) from public,anon,authenticated,service_role;

create function private.store_get_plant_photos(p_species text[]) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
  perform private.store_photo_authorize();
  if cardinality(p_species)>1000 or exists(
    select 1 from unnest(p_species) n where n is null or length(n) not between 1 and 300
  ) then raise exception 'Request up to 1000 full scientific names' using errcode='22023'; end if;
  with requested as (
    select distinct unnest(p_species) collate "C" as species where p_species is not null
    union select scientific_name from private.plant_photo_species where p_species is null
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'species',r.species,'species_id',s.species_id,'published',coalesce(s.published,false),
    'eligible',coalesce(s.published,false),'image_url',s.image_urls[1],
    'image_url_2',s.image_urls[2],'image_url_3',s.image_urls[3]
  ) order by r.species),'[]'::jsonb) into result
  from requested r left join private.plant_photo_species s on s.scientific_name=r.species;
  return result;
end $$;

create function private.store_prepare_plant_photo(
  p_operation_id uuid,p_species text,p_expected_image_url text,p_content_type text,p_size_bytes bigint,p_slot integer
) returns jsonb language plpgsql security definer set search_path='' as $$
declare op private.plant_photo_operations; species private.plant_photo_species; origin text; object_path text;
begin
  perform private.store_photo_authorize();
  if p_operation_id is null or p_species is null or length(p_species) not between 1 and 300
    or p_content_type is distinct from 'image/jpeg' or p_size_bytes is null or p_size_bytes not between 1 and 5242880
    or p_slot is null or p_slot not between 1 and 3 or length(p_expected_image_url)>2048 then
    raise exception 'Choose a species, a photo position and a JPEG up to 5 MiB' using errcode='22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('plant-photo:'||p_operation_id::text,0));
  select * into op from private.plant_photo_operations where operation_id=p_operation_id;
  if found then
    if op.actor_id<>auth.uid() or op.slot<>p_slot or op.expected_image_url is distinct from p_expected_image_url
      or op.size_bytes<>p_size_bytes or not exists(select 1 from private.plant_photo_species s
        where s.species_id=op.species_id and s.scientific_name=p_species) then
      raise exception 'This photo operation belongs to a different request' using errcode='22023';
    end if;
    return private.plant_photo_result(p_operation_id);
  end if;
  select public_origin into origin from private.store_photo_config where singleton;
  if origin is null then raise exception 'Photo uploads are not configured yet' using errcode='55000'; end if;
  select * into species from private.plant_photo_species where scientific_name=p_species for update;
  if not found or not species.published then
    raise exception 'Choose a published FMEG species' using errcode='22023';
  end if;
  if p_slot>cardinality(species.image_urls)+1 then
    raise exception 'Publish the previous photo first' using errcode='22023';
  end if;
  if species.image_urls[p_slot] is distinct from p_expected_image_url then
    raise exception 'The species photo changed; refresh before replacing it' using errcode='40001';
  end if;
  object_path:=species.species_id::text||'/'||p_operation_id::text||'.jpg';
  insert into private.plant_photo_operations(operation_id,species_id,actor_id,slot,expected_image_url,path,image_url,size_bytes)
    values(p_operation_id,species.species_id,auth.uid(),p_slot,p_expected_image_url,object_path,
      origin||'/storage/v1/object/public/plant-species-photos/'||object_path,p_size_bytes);
  return private.plant_photo_result(p_operation_id);
end $$;

create function private.store_publish_plant_photo(p_operation_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare op private.plant_photo_operations; species private.plant_photo_species; object storage.objects;
begin
  perform private.store_photo_authorize();
  if p_operation_id is null then raise exception 'A photo operation is required' using errcode='22023'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('plant-photo:'||p_operation_id::text,0));
  select * into op from private.plant_photo_operations where operation_id=p_operation_id;
  if not found or op.actor_id<>auth.uid() then raise exception 'Photo operation not found' using errcode='42501'; end if;
  if op.published_at is not null then return private.plant_photo_result(p_operation_id); end if;
  select * into species from private.plant_photo_species where species_id=op.species_id for update;
  if not found or not species.published then raise exception 'Choose a published FMEG species' using errcode='22023'; end if;
  if op.slot>cardinality(species.image_urls)+1 or species.image_urls[op.slot] is distinct from op.expected_image_url then
    raise exception 'The species photo changed; refresh before replacing it' using errcode='40001';
  end if;
  select * into object from storage.objects where bucket_id='plant-species-photos' and name=op.path
    and archived_at is null and not coalesce(is_delete_marker,false) for share;
  if not found then raise exception 'The photo upload is not complete; retry this operation' using errcode='55000'; end if;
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

create function public.store_get_plant_photos(p_species text[] default null) returns jsonb
language sql stable security invoker set search_path='' as $$ select private.store_get_plant_photos(p_species) $$;
create function public.store_prepare_plant_photo(
  p_operation_id uuid,p_species text,p_expected_image_url text,p_content_type text,p_size_bytes bigint,p_slot integer
) returns jsonb language sql security invoker set search_path='' as $$
  select private.store_prepare_plant_photo(p_operation_id,p_species,p_expected_image_url,p_content_type,p_size_bytes,p_slot)
$$;
create function public.store_publish_plant_photo(p_operation_id uuid) returns jsonb
language sql security invoker set search_path='' as $$ select private.store_publish_plant_photo(p_operation_id) $$;

revoke all on function private.store_get_plant_photos(text[]),private.store_prepare_plant_photo(uuid,text,text,text,bigint,integer),
  private.store_publish_plant_photo(uuid),public.store_get_plant_photos(text[]),
  public.store_prepare_plant_photo(uuid,text,text,text,bigint,integer),public.store_publish_plant_photo(uuid)
  from public,anon,authenticated,service_role;
grant execute on function private.store_get_plant_photos(text[]),private.store_prepare_plant_photo(uuid,text,text,text,bigint,integer),
  private.store_publish_plant_photo(uuid),public.store_get_plant_photos(text[]),
  public.store_prepare_plant_photo(uuid,text,text,text,bigint,integer),public.store_publish_plant_photo(uuid)
  to authenticated;

commit;
