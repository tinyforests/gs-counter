const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {database,steward}=require('./atomic-test-database');
const migration=fs.readFileSync(path.join(__dirname,'../supabase/migrations/20261213062353_store_product_photos.sql'),'utf8');
const ITEM='11111111-1111-4111-8111-111111111111';
const DRAFT='22222222-2222-4222-8222-222222222222';
const PLANT='33333333-3333-4333-8333-333333333333';
const ARCHIVED='44444444-4444-4444-8444-444444444444';
const UNCURATED='55555555-5555-4555-8555-555555555555';
const MISSING='66666666-6666-4666-8666-666666666666';
const UID='00000000-0000-4000-8000-000000000099';
const UID2='00000000-0000-4000-8000-000000000098';
const OP=n=>`aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12,'0')}`;
const ORIGIN='https://abcdefghijklmnopqrst.supabase.co';
const LEGACY='https://shop.gardenerandson.com/assets/original.jpg';
const one=async(db,sql,args=[])=>(await db.query(sql,args)).rows[0];
const admin=async db=>db.exec('reset role');
async function identity(db,email='steward@example.test',uid=UID,metadata={}){
  await db.exec('reset role; set role authenticated');
  await db.query("select set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:uid,email,role:'authenticated',user_metadata:metadata})]);
}
async function fixture(t,{configured=true}={}){
  const db=await database();t.after(()=>db.close());
  await db.exec(`
    create table public.store_products(item_id uuid primary key references public.items(id),category text not null,
      slug text unique,image_url text check(image_url is null or image_url ~ '^https://'),description text not null default '',
      published boolean not null default false,postable boolean not null default false);
    alter table public.store_products enable row level security;
    grant select,insert,update,delete on public.store_products to authenticated,service_role;
    create policy store_products_stewards on public.store_products for all to authenticated using(public.is_steward()) with check(public.is_steward());
    create schema storage;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text references storage.buckets(id),
      name text not null,owner_id text,metadata jsonb,archived_at timestamptz,is_delete_marker boolean default false,
      unique(bucket_id,name));
    alter table storage.objects enable row level security;
    grant usage on schema storage to anon,authenticated,service_role;
    grant select,insert,update,delete on storage.objects to anon,authenticated,service_role;
    insert into public.stewards(email,role) values('viewer@example.test','viewer'),('admin@example.test','admin');
    insert into public.items(id,name,price,stock,scientific_name,archived) values
      ('${ITEM}','A real fixture object',15,'{"hawthorn":2}',null,false),
      ('${DRAFT}','Unpublished book',20,'{}',null,false),
      ('${PLANT}','Plant',25,'{"hawthorn":3}','Plant species',false),
      ('${ARCHIVED}','Archived object',30,'{"hawthorn":1}',null,true),
      ('${UNCURATED}','Counter-only object',35,'{}',null,false);
    insert into public.store_products(item_id,category,image_url,published) values
      ('${ITEM}','objects','${LEGACY}',true),('${DRAFT}','books',null,false),
      ('${PLANT}','objects',null,true),('${ARCHIVED}','objects',null,true);
    create table public.photo_test_historical_orders(id integer primary key,status text);
    insert into public.photo_test_historical_orders values(1,'paid');
  `);
  await db.exec(migration);
  if(configured)await db.query('update private.store_photo_config set public_origin=$1',[ORIGIN]);
  await steward(db);
  return db;
}
async function prepare(db,n=1,{item=ITEM,expected=LEGACY,type='image/jpeg',size=1200}={}){
  return (await one(db,'select public.store_prepare_product_photo($1,$2,$3,$4,$5) result',[OP(n),item,expected,type,size])).result;
}
async function publish(db,n=1){return (await one(db,'select public.store_publish_product_photo($1) result',[OP(n)])).result;}
async function upload(db,intent,{owner=UID,type=intent.content_type,size=intent.size_bytes}={}){
  // Models metadata inserted by the Storage API. It does not claim to test the hosted file service.
  await db.query('insert into storage.objects(bucket_id,name,owner_id,metadata) values($1,$2,$3,$4)',
    [intent.bucket,intent.path,owner,JSON.stringify({mimetype:type,size})]);
}
async function rejectsCode(promise,code){await assert.rejects(promise,error=>error.code===code);}

test('bucket restrictions, disabled initial origin and grants are explicit',async t=>{
  const db=await fixture(t,{configured:false});
  await rejectsCode(prepare(db), '55000');
  await admin(db);
  const bucket=await one(db,"select public,file_size_limit,allowed_mime_types from storage.buckets where id='store-product-photos'");
  assert.equal(bucket.public,true);assert.equal(Number(bucket.file_size_limit),5242880);
  assert.deepEqual(bucket.allowed_mime_types,['image/jpeg','image/png','image/webp']);
  for(const role of ['anon','authenticated']){
    const a=await one(db,"select has_table_privilege($1,'private.store_photo_operations','SELECT') operations,has_table_privilege($1,'private.store_photo_config','UPDATE') config",[role]);
    assert.deepEqual(a,{operations:false,config:false});
  }
  await rejectsCode(db.query('update private.store_photo_config set public_origin=$1',['https://attacker.example']), '23514');
});

test('anonymous, nonallowlisted and read-only roles cannot manage photos; user_metadata cannot grant access',async t=>{
  const db=await fixture(t);
  await db.exec('reset role; set role anon');
  await rejectsCode(db.query('select public.store_get_product_photos(null)'), '42501');
  await identity(db,'outsider@example.test',UID,{role:'admin',email:'steward@example.test'});
  await rejectsCode(prepare(db), '42501');
  await identity(db,'viewer@example.test');
  await rejectsCode(prepare(db), '42501');
  await rejectsCode(db.query('select public.store_get_product_photos(null)'), '42501');
  await identity(db,'admin@example.test');
  assert.equal((await prepare(db)).status,'prepared');
});

test('metadata includes requested missing and ineligible items without publishing anything',async t=>{
  const db=await fixture(t);
  const rows=(await one(db,'select public.store_get_product_photos($1) result',[[ITEM,DRAFT,PLANT,ARCHIVED,UNCURATED,MISSING]])).result;
  assert.equal(rows.length,6);
  const byId=Object.fromEntries(rows.map(x=>[x.item_id,x]));
  assert.deepEqual(byId[MISSING],{item_id:MISSING,image_url:null,published:false,eligible:false});
  for(const id of [PLANT,ARCHIVED,UNCURATED])assert.equal(byId[id].eligible,false);
  assert.deepEqual(byId[DRAFT],{item_id:DRAFT,image_url:null,published:false,eligible:false});
  assert.equal((await one(db,'select public.store_get_product_photos($1) result',[[]])).result.length,0);
});

test('prepare rejects plants, archived, missing and uncurated items plus unsafe file declarations',async t=>{
  const db=await fixture(t);let n=1;
  for(const item of [DRAFT,PLANT,ARCHIVED,UNCURATED,MISSING])await rejectsCode(prepare(db,n++,{item,expected:null}), '22023');
  for(const type of ['image/svg+xml','text/html','image/heic',null])await rejectsCode(prepare(db,n++,{type}), '22023');
  for(const size of [0,-1,5242881,null])await rejectsCode(prepare(db,n++,{size}), '22023');
  await rejectsCode(prepare(db,n++,{expected:null}), '40001');
  assert.equal((await prepare(db,n++,{type:'image/webp',size:5242880})).path,`${ITEM}/${OP(n-1)}.webp`);
});

test('prepare replay freezes actor, product, previous image, MIME, size and server-created path',async t=>{
  const db=await fixture(t);const intent=await prepare(db);
  assert.equal(intent.path,`${ITEM}/${OP(1)}.jpg`);
  assert.equal(intent.image_url,`${ORIGIN}/storage/v1/object/public/store-product-photos/${intent.path}`);
  assert.equal(intent.uploaded,false);assert.equal(intent.status,'prepared');
  assert.equal(intent.product_published,true);assert.equal(intent.expected_image_url,LEGACY);
  assert.deepEqual(await prepare(db),intent);
  await rejectsCode(prepare(db,1,{size:1201}), '22023');
  await rejectsCode(prepare(db,1,{item:DRAFT,expected:null}), '22023');
  await identity(db,'steward@example.test',UID2);
  await rejectsCode(prepare(db), '22023');
  await rejectsCode(publish(db), '42501');
});

test('Storage insert requires exact frozen path and actor, not merely a steward login',async t=>{
  const db=await fixture(t);const intent=await prepare(db);
  await rejectsCode(upload(db,{...intent,path:`${DRAFT}/${OP(1)}.jpg`}), '42501');
  await rejectsCode(upload(db,{...intent,path:`${ITEM}/${OP(2)}.jpg`}), '42501');
  await identity(db,'steward@example.test',UID2);
  await rejectsCode(upload(db,intent,{owner:UID2}), '42501');
  await identity(db);await upload(db,intent);
  assert.equal((await prepare(db)).uploaded,true);
});

test('lost upload reply is recoverable and same path cannot be overwritten or deleted',async t=>{
  const db=await fixture(t);const intent=await prepare(db);await upload(db,intent);
  assert.equal((await prepare(db)).uploaded,true);
  await rejectsCode(upload(db,intent), '23505');
  await admin(db);
  // Even another permissive policy cannot remove the dedicated bucket's immutable guard.
  await db.exec('create policy broad_existing_policy on storage.objects for all to authenticated using(true) with check(true)');
  await identity(db);
  assert.equal((await db.query('update storage.objects set metadata=$1 where name=$2',[JSON.stringify({mimetype:'text/html',size:1}),intent.path])).affectedRows,0);
  assert.equal((await db.query('delete from storage.objects where name=$1',[intent.path])).affectedRows,0);
  assert.equal((await publish(db)).status,'published');
});

test('publish requires a complete matching stored object and leaves current image untouched on failure',async t=>{
  const db=await fixture(t);await prepare(db);
  await rejectsCode(publish(db), '55000');
  assert.equal((await prepare(db)).status,'prepared');
  await admin(db);
  assert.equal((await one(db,'select image_url from public.store_products where item_id=$1',[ITEM])).image_url,LEGACY);
});

test('wrong owner, MIME or size cannot publish even when the exact path exists',async t=>{
  const db=await fixture(t);let n=1;
  for(const bad of [{owner:UID2},{type:'image/png'},{size:1201},{size:'not-a-size'}]){
    await identity(db);const intent=await prepare(db,n);await upload(db,intent,bad);
    await rejectsCode(publish(db,n++), '22023');
  }
  await admin(db);
  assert.equal((await one(db,'select image_url from public.store_products where item_id=$1',[ITEM])).image_url,LEGACY);
});

test('publication changes only the photo and records one durable operation; lost replies replay',async t=>{
  const db=await fixture(t);await admin(db);
  const before=JSON.stringify((await db.query('select * from public.items order by id')).rows);
  const products=(await db.query('select to_jsonb(p)-\'image_url\' as row from public.store_products p order by item_id')).rows;
  await identity(db);const intent=await prepare(db);await upload(db,intent);
  const result=await publish(db);assert.equal(result.status,'published');assert.equal(result.uploaded,true);
  assert.deepEqual(await publish(db),result);assert.deepEqual(await prepare(db),result);
  await admin(db);
  assert.equal(JSON.stringify((await db.query('select * from public.items order by id')).rows),before);
  assert.deepEqual((await db.query('select to_jsonb(p)-\'image_url\' as row from public.store_products p order by item_id')).rows,products);
  assert.equal(Number((await one(db,'select count(*) n from private.store_photo_operations where published_at is not null')).n),1);
  assert.equal((await one(db,'select status from public.photo_test_historical_orders where id=1')).status,'paid');
  assert.equal(Number((await one(db,'select count(*) n from public.sales')).n),0);
  assert.equal(Number((await one(db,'select count(*) n from public.movements')).n),0);
});

test('competing prepared photos cannot overwrite a newer image and orphan remains recoverable',async t=>{
  const db=await fixture(t);const first=await prepare(db,1);const stale=await prepare(db,2);
  await upload(db,first);await upload(db,stale);await publish(db,1);
  await rejectsCode(publish(db,2), '40001');
  assert.equal((await prepare(db,2)).uploaded,true); // replay is not a second write
  await admin(db);
  assert.equal((await one(db,'select image_url from public.store_products where item_id=$1',[ITEM])).image_url,first.image_url);
  assert.equal(Number((await one(db,'select count(*) n from storage.objects')).n),2);
});

test('replaying an old successful operation after a later replacement never restores the old photo',async t=>{
  const db=await fixture(t);const first=await prepare(db,1);await upload(db,first);await publish(db,1);
  const next=await prepare(db,2,{expected:first.image_url});await upload(db,next);await publish(db,2);
  const replay=await publish(db,1);
  assert.equal(replay.image_url,first.image_url);
  assert.equal(replay.current_image_url,next.image_url);
  assert.equal(replay.status,'published');
  assert.equal((await prepare(db,1)).current_image_url,next.image_url);
  await admin(db);
  assert.equal((await one(db,'select image_url from public.store_products where item_id=$1',[ITEM])).image_url,next.image_url);
});

test('unpublished products cannot receive photos or become published through this workflow',async t=>{
  const db=await fixture(t);
  await rejectsCode(prepare(db,1,{item:DRAFT,expected:null}),'22023');
  await admin(db);
  const row=await one(db,'select published,image_url from public.store_products where item_id=$1',[DRAFT]);
  assert.equal(row.published,false);assert.equal(row.image_url,null);
});

test('first photo publishes from a null URL without changing the already-published flag',async t=>{
  const db=await fixture(t);await admin(db);
  await db.query('update public.store_products set published=true where item_id=$1',[DRAFT]);await identity(db);
  const intent=await prepare(db,1,{item:DRAFT,expected:null});await upload(db,intent);
  const result=await publish(db);
  assert.equal(result.current_image_url,intent.image_url);assert.equal(result.product_published,true);
});

test('unpublishing after prepare blocks both new uploads and final publication',async t=>{
  const db=await fixture(t);const first=await prepare(db,1);const second=await prepare(db,2);await upload(db,first);
  await admin(db);await db.query('update public.store_products set published=false where item_id=$1',[ITEM]);await identity(db);
  await rejectsCode(upload(db,second),'42501');await rejectsCode(publish(db,1),'22023');
  const row=(await one(db,'select public.store_get_product_photos($1) result',[[ITEM]])).result[0];
  assert.equal(row.eligible,false);assert.equal(row.published,false);assert.equal(row.image_url,LEGACY);
});

test('archiving or turning an item into a plant after preparation blocks upload and publication',async t=>{
  const db=await fixture(t);const intent=await prepare(db);await upload(db,intent);
  await admin(db);await db.query('update public.items set archived=true where id=$1',[ITEM]);await identity(db);
  await rejectsCode(publish(db),'22023');
  await admin(db);await db.query('update public.store_products set published=true where item_id=$1',[DRAFT]);await identity(db);
  const draft=await prepare(db,2,{item:DRAFT,expected:null});
  await admin(db);await db.query("update public.items set plant_size='14cm' where id=$1",[DRAFT]);await identity(db);
  await rejectsCode(upload(db,draft),'42501');
});

test('revoking an allowlist role immediately blocks both upload and publish',async t=>{
  const db=await fixture(t);const first=await prepare(db,1);const second=await prepare(db,2);await upload(db,first);
  await admin(db);await db.exec("update public.stewards set role='viewer' where email='steward@example.test'");await identity(db);
  await rejectsCode(upload(db,second),'42501');await rejectsCode(publish(db,1),'42501');
});

test('direct image mutation and remove/recreate are denied but non-photo curation remains available',async t=>{
  const db=await fixture(t);
  await rejectsCode(db.query('update public.store_products set image_url=$1 where item_id=$2',['https://elsewhere.example/photo.jpg',ITEM]),'42501');
  await rejectsCode(db.query('delete from public.store_products where item_id=$1',[ITEM]),'42501');
  await rejectsCode(db.query('insert into public.store_products(item_id,category,image_url) values($1,$2,$3)',[UNCURATED,'objects','https://elsewhere.example/photo.jpg']),'42501');
  await db.query('update public.store_products set description=$1 where item_id=$2',['Updated copy',ITEM]);
  await db.query('insert into public.store_products(item_id,category) values($1,$2)',[UNCURATED,'objects']);
  const rows=(await one(db,'select public.store_get_product_photos($1) result',[[UNCURATED]])).result;
  assert.equal(rows[0].image_url,null);assert.equal(rows[0].published,false);
});

test('staging readiness probe rolls back its prepared operation and never creates a Storage object',async t=>{
  const db=await fixture(t);await admin(db);
  await db.query('update private.store_photo_config set public_origin=$1',['https://iclwvvoarpfmssntkavz.supabase.co']);
  const sql=fs.readFileSync(path.join(__dirname,'../supabase/tests/store_product_photos_readiness.sql'),'utf8');
  const results=await db.exec(sql);
  const outcome=results.flatMap(r=>r.rows||[]).find(r=>r.result)?.result;
  assert.equal(outcome.passed,true);assert.equal(Object.keys(outcome.checks).length,9);
  assert.ok(Object.values(outcome.checks).every(Boolean));
  assert.equal(Number((await one(db,'select count(*) n from private.store_photo_operations')).n),0);
  assert.equal(Number((await one(db,'select count(*) n from storage.objects')).n),0);
});
