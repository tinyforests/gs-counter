const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {database,steward}=require('./atomic-test-database');
const sql=name=>fs.readFileSync(path.join(__dirname,'../supabase',name),'utf8');
const photos=sql('migrations/20261213062353_store_product_photos.sql');
const gallery=sql('migrations/20261216230116_store_product_gallery.sql');
const plantMigration=sql('migrations/20261216234101_plant_species_photos.sql');
const heroMigration=sql('migrations/20261217002213_shop_hero_photos.sql');
const origin='https://abcdefghijklmnopqrst.supabase.co';
const actor='00000000-0000-4000-8000-000000000099';
const id=n=>'aaaaaaaa-aaaa-4aaa-8aaa-'+String(n).padStart(12,'0');
const categories=['objects','books','tools'];
const one=async (db,query,args=[])=>(await db.query(query,args)).rows[0];
const throws=(promise,code)=>assert.rejects(promise,error=>error.code===code);
const admin=db=>db.exec('reset role');
const prepare=async (db,op,{expected=null,category='objects',mime='image/jpeg',size=1234}={})=>(await one(db,
  'select public.store_prepare_hero_photo($1,$2,$3,$4,$5) result',
  [id(op),category,expected,mime,size])).result;
const publish=async (db,op)=>(await one(db,'select public.store_publish_hero_photo($1) result',[id(op)])).result;
const metadata=async (db,keys=null)=>(await one(db,'select public.store_get_hero_photos($1) result',[keys])).result;
const upload=async (db,intent,{owner=actor,size=1234,mime='image/jpeg',bucket=intent.bucket}={})=>db.query(
  'insert into storage.objects(bucket_id,name,owner_id,metadata) values($1,$2,$3,$4)',
  [bucket,intent.path,owner,JSON.stringify({mimetype:mime,size})]);
const publicGallery=async db=>(await one(db,'select public.shop_hero_photos() images')).images;
const anonymous=db=>db.exec('reset role; set role anon');
const snapshot=async db=>one(db,`select
  (select jsonb_agg(to_jsonb(i) order by i.id) from public.items i) as items,
  (select jsonb_agg(to_jsonb(p) order by p.item_id) from public.store_products p) as products,
  (select count(*) from private.store_photo_operations) as shop_photo_operations,
  (select jsonb_agg(to_jsonb(p) order by p.species_id) from private.plant_photo_species p) as plant_photos,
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
    insert into public.items(id,name,price,stock,archived) values ('${id(1)}','Book',35,'{"hawthorn":0}',false);
    insert into public.store_products(item_id,category,slug,image_url,published)
      values ('${id(1)}','books','book','https://example.test/book.jpg',true);
  `);
  await db.exec(photos);
  await db.query('update private.store_photo_config set public_origin=$1',[origin]);
  await db.exec(gallery);
  await db.exec(plantMigration);
  await db.exec(heroMigration);await steward(db);return db;
}

test('only three exact hero keys exist, with null overrides and no public rows until publication',async t=>{
  const db=await setup(t);
  const rows=await metadata(db);
  assert.deepEqual(rows.map(row=>row.category),categories);
  assert.equal(new Set(rows.map(row=>row.category_id)).size,3);
  for(const row of rows){
    assert.deepEqual(row,{category:row.category,category_id:row.category_id,published:true,eligible:true,image_url:null});
    assert.match(row.category_id,/^[0-9a-f-]{36}$/);
  }
  assert.deepEqual(await metadata(db,['books','books']),[rows[1]]);
  assert.deepEqual(await publicGallery(db),[]);
  for(const category of [null,'','Objects','books ','plants','../objects']){
    await throws(metadata(db,[category]),'22023');
    await throws(prepare(db,5,{category}),'22023');
  }
  for(const keys of [[],[...categories,'tools'],[['books']]])await throws(metadata(db,keys),'22023');
  await admin(db);await db.exec('update private.store_photo_config set public_origin=null');await steward(db);
  await throws(prepare(db,6),'55000');
});

test('independent covers publish and replay without changing product photos, stock, sales or plants',async t=>{
  const db=await setup(t);await admin(db);const before=await snapshot(db);await steward(db);
  const [objects]=await metadata(db);
  const first=await prepare(db,10);
  const path=objects.category_id+'/'+id(10)+'.jpg';
  assert.deepEqual(first,{
    operation_id:id(10),category:'objects',category_id:objects.category_id,slot:1,
    bucket:'shop-hero-photos',path,content_type:'image/jpeg',size_bytes:1234,max_bytes:5242880,
    expected_image_url:null,image_url:origin+'/storage/v1/object/public/shop-hero-photos/'+path,
    current_image_url:null,uploaded:false,status:'prepared',product_published:true
  });
  assert.deepEqual(await prepare(db,10),first);
  await upload(db,first);
  assert.equal((await prepare(db,10)).uploaded,true);
  assert.deepEqual(await publicGallery(db),[]);
  const saved=await publish(db,10);
  assert.deepEqual(saved,{...first,status:'published',current_image_url:first.image_url,uploaded:true});
  assert.deepEqual(await publish(db,10),saved);
  const books=await prepare(db,11,{category:'books'}),tools=await prepare(db,12,{category:'tools'});
  const replace=await prepare(db,13,{expected:first.image_url});
  await upload(db,tools);await upload(db,books);await upload(db,replace);
  await publish(db,12);await publish(db,13);await publish(db,11);
  const replay=await publish(db,10);
  assert.deepEqual(replay,{...saved,current_image_url:replace.image_url});
  assert.deepEqual(await prepare(db,10),replay);
  assert.deepEqual((await metadata(db)).map(r=>r.image_url),[replace.image_url,books.image_url,tools.image_url]);
  await anonymous(db);
  assert.deepEqual(await publicGallery(db),[replace,books,tools].map(({category,image_url})=>({category,image_url})));
  await admin(db);assert.deepEqual(await snapshot(db),before);
  assert.equal((await one(db,'select count(*)::int n from private.shop_hero_photo_operations where published_at is not null')).n,4);
});

test('anonymous readers see no unpublished covers, editor IDs or operation data and cannot write',async t=>{
  const db=await setup(t);
  const first=await prepare(db,20);await upload(db,first);await publish(db,20);
  const next=await prepare(db,21,{expected:first.image_url});await upload(db,next);
  await anonymous(db);
  assert.deepEqual(await publicGallery(db),[{category:'objects',image_url:first.image_url}]);
  await throws(metadata(db),'42501');await throws(prepare(db,22),'42501');await throws(publish(db,20),'42501');
  await throws(db.query('select category_id from private.shop_hero_categories'),'42501');
  assert.equal((await db.query('select category,image_url from private.shop_hero_categories')).rows.length,1);
  await throws(db.query('select * from private.shop_hero_photo_operations'),'42501');
  await throws(db.query('update private.shop_hero_categories set published=false'),'42501');
  await admin(db);await db.query("update private.shop_hero_categories set published=false where category='objects'");
  await anonymous(db);assert.deepEqual(await publicGallery(db),[]);
  await steward(db);assert.equal((await metadata(db))[0].eligible,false);
  assert.equal((await publish(db,20)).product_published,false);
  await throws(prepare(db,23,{expected:first.image_url}),'22023');await throws(publish(db,21),'22023');
});

test('format, path, category, actor, size and archived-file substitutions are rejected',async t=>{
  const db=await setup(t);
  for(const mime of [null,'image/png','image/webp','text/html'])await throws(prepare(db,30,{mime}),'22023');
  for(const size of [null,0,5242881])await throws(prepare(db,30,{size}),'22023');
  assert.equal((await prepare(db,29,{size:5242880})).size_bytes,5242880);
  const intent=await prepare(db,30);
  await throws(prepare(db,30,{category:'tools'}),'22023');
  await throws(prepare(db,30,{size:1235}),'22023');await throws(prepare(db,30,{expected:'changed'}),'22023');
  await throws(upload(db,{...intent,path:id(77)+'/'+id(30)+'.jpg'}),'42501');
  for(const bucket of ['store-product-photos','plant-species-photos'])await throws(upload(db,intent,{bucket}),'42501');
  await throws(publish(db,30),'55000');
  await db.query("select set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:id(98),email:'steward@example.test',role:'authenticated'})]);
  await throws(upload(db,intent),'42501');await throws(prepare(db,30),'22023');await throws(publish(db,30),'42501');
  await steward(db);await upload(db,intent,{owner:id(98)});await throws(publish(db,30),'22023');
  await upload(db,await prepare(db,31),{size:999});await throws(publish(db,31),'22023');
  await upload(db,await prepare(db,32),{mime:'image/webp'});await throws(publish(db,32),'22023');
  const archived=await prepare(db,33),deleted=await prepare(db,34);
  await upload(db,archived);await upload(db,deleted);
  await admin(db);await db.query('update storage.objects set archived_at=now() where name=$1',[archived.path]);
  await db.query('update storage.objects set is_delete_marker=true where name=$1',[deleted.path]);
  await steward(db);await throws(publish(db,33),'55000');await throws(publish(db,34),'55000');
  assert.deepEqual(await publicGallery(db),[]);
});

test('stale edits and revoked stewards cannot overwrite a newer cover',async t=>{
  const db=await setup(t);
  const first=await prepare(db,40),second=await prepare(db,41),third=await prepare(db,42);
  await upload(db,first);await upload(db,second);await publish(db,40);
  await throws(publish(db,41),'40001');await throws(upload(db,third),'42501');await throws(prepare(db,43),'40001');
  assert.equal((await metadata(db))[0].image_url,first.image_url);
  const prepared=await prepare(db,44,{expected:first.image_url});await upload(db,prepared);
  await admin(db);await db.query("update public.stewards set role='viewer' where email='steward@example.test'");
  await steward(db);await throws(publish(db,44),'42501');await throws(metadata(db),'42501');
  await steward(db,'outsider@example.test');await throws(prepare(db,45),'42501');
  await admin(db);await db.query("update public.stewards set role='admin' where email='steward@example.test'");
  await steward(db);assert.equal((await publish(db,44)).status,'published');
  await throws(db.query('update private.shop_hero_categories set image_url=null'),'42501');
  await throws(db.query('select private.shop_hero_photo_result($1)',[id(40)]),'42501');
});

test('restrictive storage guards stay effective alongside a broader permissive policy',async t=>{
  const db=await setup(t);
  const valid=await prepare(db,50);
  await admin(db);await db.exec('create policy broad_access on storage.objects for all to anon,authenticated using (true) with check (true)');
  await anonymous(db);await throws(upload(db,valid),'42501');
  await steward(db);await throws(upload(db,{...valid,path:'forged.jpg'}),'42501');
  await upload(db,valid);await publish(db,50);await throws(upload(db,valid),'42501');
  for(const role of [steward,anonymous]){
    await role(db);
    assert.equal((await db.query("update storage.objects set name='new.jpg' where bucket_id='shop-hero-photos'")).affectedRows,0);
    assert.equal((await db.query("delete from storage.objects where bucket_id='shop-hero-photos'")).affectedRows,0);
  }
});

test('staging readiness probe is origin-bound and rolls back cover and ledger changes',async t=>{
  const db=await setup(t);
  const probe=sql('tests/shop_hero_photos_readiness.sql');
  await admin(db);
  await assert.rejects(db.exec(probe),/configured staging project/);await db.exec('rollback');
  await db.query('update private.store_photo_config set public_origin=$1',['https://iclwvvoarpfmssntkavz.supabase.co']);
  const state=()=>one(db,`select
    (select md5(jsonb_agg(to_jsonb(s) order by s.category_id)::text) from private.shop_hero_categories s) as covers,
    (select count(*) from private.shop_hero_photo_operations) as operations,
    (select count(*) from storage.objects) as files`);
  const before=await state();
  const result=(await db.exec(probe)).flatMap(q=>q.rows).find(r=>r.result)?.result;
  assert.equal(result.passed,true);assert.equal(Object.keys(result.checks).length,9);
  assert.ok(Object.values(result.checks).every(Boolean));assert.deepEqual(await state(),before);
});
