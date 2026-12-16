const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {database,steward}=require('./atomic-test-database');
const sql=name=>fs.readFileSync(path.join(__dirname,'../supabase',name),'utf8');
const photos=sql('migrations/20261213062353_store_product_photos.sql');
const gallery=sql('migrations/20261216230116_store_product_gallery.sql');
const plantMigration=sql('migrations/20261216234101_plant_species_photos.sql');
const fmeg=JSON.parse(fs.readFileSync(path.join(__dirname,'../data/fmeg-species.json'),'utf8'));
const origin='https://abcdefghijklmnopqrst.supabase.co';
const actor='00000000-0000-4000-8000-000000000099';
const id=n=>'aaaaaaaa-aaaa-4aaa-8aaa-'+String(n).padStart(12,'0');
const name='Acacia acinacea',other='Acacia dealbata';
const one=async (db,query,args=[])=>(await db.query(query,args)).rows[0];
const throws=(promise,code)=>assert.rejects(promise,error=>error.code===code);
const admin=db=>db.exec('reset role');
const prepare=async (db,op,slot=1,{expected=null,species=name,mime='image/jpeg',size=1234}={})=>(await one(db,
  'select public.store_prepare_plant_photo($1,$2,$3,$4,$5,$6) result',
  [id(op),species,expected,mime,size,slot])).result;
const publish=async (db,op)=>(await one(db,'select public.store_publish_plant_photo($1) result',[id(op)])).result;
const metadata=async (db,species=[name])=>(await one(db,'select public.store_get_plant_photos($1) result',[species])).result;
const upload=async (db,intent,{owner=actor,size=1234,mime='image/jpeg',bucket=intent.bucket}={})=>db.query(
  'insert into storage.objects(bucket_id,name,owner_id,metadata) values($1,$2,$3,$4)',
  [bucket,intent.path,owner,JSON.stringify({mimetype:mime,size})]);
const publicGallery=async db=>(await one(db,'select public.plant_species_gallery() images')).images;
const anonymous=db=>db.exec('reset role; set role anon');
const snapshot=async db=>one(db,`select
  (select jsonb_agg(to_jsonb(i) order by i.id) from public.items i) as items,
  (select jsonb_agg(to_jsonb(p) order by p.item_id) from public.store_products p) as products,
  (select count(*) from private.store_photo_operations) as shop_photo_operations,
  (select count(*) from public.sales) as sales`);
async function setup(t){
  const db=await database();t.after(()=>db.close());
  await db.exec(`
    create table public.store_products(
      item_id uuid primary key references public.items(id), category text not null,
      slug text unique, image_url text check(image_url is null or image_url ~ '^https://'),
      description text not null default '', published boolean not null default false,
      postable boolean not null default false
    );
    alter table public.store_products enable row level security;
    grant select,insert,update,delete on public.store_products to authenticated,service_role;
    create policy store_products_stewards on public.store_products for all to authenticated
      using(public.is_steward()) with check(public.is_steward());
    create schema storage;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(
      id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets(id),
      name text not null,owner_id text,metadata jsonb,archived_at timestamptz,
      is_delete_marker boolean default false,unique(bucket_id,name)
    );
    alter table storage.objects enable row level security;
    grant usage on schema storage to anon,authenticated,service_role;
    grant select,insert,update,delete on storage.objects to anon,authenticated,service_role;
    insert into public.items(id,name,price,stock,scientific_name,plant_size,archived) values
      ('${id(1)}','Tubestock',4.4,'{"hawthorn":0}','${name}','Tubestock',false),
      ('${id(2)}','14cm',22,'{}','${name}','14 cm pot',false),
      ('${id(3)}','Made-up name',30,'{"hawthorn":5}','Unknown taxon','Tubestock',false);
    insert into public.stewards(email,role) values('viewer@example.test','viewer');
  `);
  await db.exec(photos);
  await db.query('update private.store_photo_config set public_origin=$1',[origin]);
  await db.exec(gallery);
  await db.exec(plantMigration);await steward(db);return db;
}


test('all exact FMEG taxa, mirrored pot sizes and zero stock work independently of stock item edits',async t=>{
  const db=await setup(t);
  const rows=await metadata(db,null);
  const expected=fmeg.plants.map(x=>x.scientificName).sort();
  assert.deepEqual(rows.map(r=>r.species),expected);
  assert.equal(new Set(rows.map(r=>r.species_id)).size,expected.length);
  assert.ok(rows.every(r=>r.eligible && r.published && !r.image_url && !r.image_url_2 && !r.image_url_3));
  assert.equal((await metadata(db,[name,name])).length,1);
  for(const species of ['Unknown taxon',name.toLowerCase(),name+' ','Wahlenbergia gracilis','Gold-dust Wattle']){
    const [row]=await metadata(db,[species]);assert.equal(row.species_id,null);assert.equal(row.eligible,false);
    await throws(prepare(db,20,1,{species}),'22023');
  }
  await throws(metadata(db,Array(1001).fill(name)),'22023');
  await throws(metadata(db,[null]),'22023');
  assert.deepEqual(await metadata(db,[]),[]);
  const [a,b]=await metadata(db,['Wahlenbergia gracilis s.l.','Wahlenbergia gracilis s.s.']);
  assert.ok(a.eligible && b.eligible);assert.notEqual(a.species_id,b.species_id);
});

test('three ordered JPEGs, exact replays and per-slot replacements leave stock and shop photos unchanged',async t=>{
  const db=await setup(t);await admin(db);const before=await snapshot(db);await steward(db);
  assert.deepEqual(await publicGallery(db),[]);
  const first=await prepare(db,10);
  assert.equal(first.slot,1);assert.equal(first.species,name);assert.equal(first.product_published,true);
  assert.equal(first.species_id,(await metadata(db))[0].species_id);
  assert.equal(first.path,first.species_id+'/'+id(10)+'.jpg');
  assert.equal(first.image_url,origin+'/storage/v1/object/public/plant-species-photos/'+first.path);
  assert.equal(first.bucket,'plant-species-photos');assert.equal(first.current_image_url,null);
  assert.equal(first.expected_image_url,null);assert.equal(first.uploaded,false);
  assert.deepEqual(await prepare(db,10),first);
  await upload(db,first);assert.equal((await prepare(db,10)).uploaded,true);
  assert.deepEqual(await publicGallery(db),[]);
  const saved=await publish(db,10);assert.equal(saved.status,'published');assert.deepEqual(await publish(db,10),saved);
  const second=await prepare(db,11,2);await upload(db,second);await publish(db,11);
  const third=await prepare(db,12,3),replace=await prepare(db,13,2,{expected:second.image_url});
  await upload(db,third);await upload(db,replace);await publish(db,13);await publish(db,12);
  const replay=await publish(db,11);assert.equal(replay.current_image_url,replace.image_url);
  assert.equal(replay.image_url,second.image_url);assert.equal(replay.status,'published');
  const [row]=await metadata(db);assert.deepEqual([row.image_url,row.image_url_2,row.image_url_3],[first.image_url,replace.image_url,third.image_url]);
  await anonymous(db);assert.deepEqual(await publicGallery(db),[{scientific_name:name,image_urls:[first.image_url,replace.image_url,third.image_url]}]);
  await admin(db);assert.deepEqual(await snapshot(db),before);
  assert.equal((await one(db,'select count(*)::int n from private.plant_photo_operations where published_at is not null')).n,4);
});

test('anonymous gallery is read-only and contains no unpublished taxa, actor data or operation metadata',async t=>{
  const db=await setup(t);
  const first=await prepare(db,20);await upload(db,first);await publish(db,20);
  await anonymous(db);
  assert.deepEqual(await publicGallery(db),[{scientific_name:name,image_urls:[first.image_url]}]);
  await throws(metadata(db),'42501');await throws(prepare(db,21),'42501');await throws(publish(db,20),'42501');
  await throws(db.query('select species_id from private.plant_photo_species'),'42501');
  assert.equal((await db.query('select scientific_name,image_urls from private.plant_photo_species')).rows.length,1);
  await throws(db.query('select * from private.plant_photo_operations'),'42501');
  await throws(db.query('update private.plant_photo_species set published=false'),'42501');
  await admin(db);await db.query('update private.plant_photo_species set published=false where scientific_name=$1',[name]);
  await anonymous(db);assert.deepEqual(await publicGallery(db),[]);
  await steward(db);assert.equal((await metadata(db))[0].eligible,false);
  assert.equal((await publish(db,20)).product_published,false);await throws(prepare(db,22,2),'22023');
});

test('rejects slot gaps and actor, format, size, path, species or slot substitutions',async t=>{
  const db=await setup(t);
  for(const slot of [0,2,3,4,null])await throws(prepare(db,30,slot),'22023');
  for(const mime of [null,'image/png','image/webp','text/html'])await throws(prepare(db,30,1,{mime}),'22023');
  for(const size of [null,0,5242881])await throws(prepare(db,30,1,{size}),'22023');
  const intent=await prepare(db,30);
  await throws(prepare(db,30,1,{species:other}),'22023');await throws(prepare(db,30,2),'22023');
  await throws(prepare(db,30,1,{size:1235}),'22023');await throws(prepare(db,30,1,{expected:'changed'}),'22023');
  await throws(upload(db,{...intent,path:id(77)+'/'+id(30)+'.jpg'}),'42501');
  await throws(upload(db,intent,{bucket:'store-product-photos'}),'42501');
  await throws(publish(db,30),'55000');
  await db.query("select set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:id(98),email:'steward@example.test',role:'authenticated'})]);
  await throws(upload(db,intent),'42501');await throws(prepare(db,30),'22023');await throws(publish(db,30),'42501');
  await steward(db);await upload(db,intent,{owner:id(98)});await throws(publish(db,30),'22023');
  await upload(db,await prepare(db,31),{size:999});await throws(publish(db,31),'22023');
  await upload(db,await prepare(db,32),{mime:'image/webp'});await throws(publish(db,32),'22023');
  assert.deepEqual(await publicGallery(db),[]);
});

test('same-slot compare-and-swap blocks stale uploads and stale publication, including after revocation',async t=>{
  const db=await setup(t);
  const first=await prepare(db,40),second=await prepare(db,41),third=await prepare(db,42);
  await upload(db,first);await upload(db,second);await publish(db,40);
  await throws(publish(db,41),'40001');await throws(upload(db,third),'42501');await throws(prepare(db,43),'40001');
  assert.equal((await metadata(db))[0].image_url,first.image_url);
  const prepared=await prepare(db,44,2);await upload(db,prepared);
  await admin(db);await db.query("update public.stewards set role='viewer' where email='steward@example.test'");
  await steward(db);await throws(publish(db,44),'42501');await throws(metadata(db),'42501');
  await steward(db,'outsider@example.test');await throws(prepare(db,45),'42501');
  await admin(db);await db.query("update public.stewards set role='admin' where email='steward@example.test'");
  await steward(db);assert.equal((await publish(db,44)).status,'published');
  await throws(db.query('update private.plant_photo_species set image_urls=array[]::text[]'),'42501');
  await throws(db.query('select private.plant_photo_result($1)',[id(40)]),'42501');
  assert.equal((await db.query("delete from storage.objects where bucket_id='plant-species-photos'")).affectedRows,0);
});

test('staging readiness probe is origin-bound and rolls back species and ledger changes',async t=>{
  const db=await setup(t);
  const probe=sql('tests/plant_species_photos_readiness.sql');
  await admin(db);
  await assert.rejects(db.exec(probe),/configured staging project/);await db.exec('rollback');
  await db.query('update private.store_photo_config set public_origin=$1',['https://iclwvvoarpfmssntkavz.supabase.co']);
  const state=()=>one(db,`select
    (select md5(jsonb_agg(to_jsonb(s) order by s.species_id)::text) from private.plant_photo_species s) as species,
    (select count(*) from private.plant_photo_operations) as operations,
    (select count(*) from storage.objects) as files`);
  const before=await state();
  const result=(await db.exec(probe)).flatMap(q=>q.rows).find(r=>r.result)?.result;
  assert.equal(result.passed,true);assert.equal(Object.keys(result.checks).length,9);
  assert.ok(Object.values(result.checks).every(Boolean));assert.deepEqual(await state(),before);
});
