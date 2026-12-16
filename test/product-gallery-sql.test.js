const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {database,steward}=require('./atomic-test-database');
const sql=name=>fs.readFileSync(path.join(__dirname,'../supabase',name),'utf8');
const photos=sql('migrations/20261213062353_store_product_photos.sql');
const gallery=sql('migrations/20261216230116_store_product_gallery.sql');
const origin='https://abcdefghijklmnopqrst.supabase.co';
const cover='https://shop.gardenerandson.com/assets/original.jpg';
const actor='00000000-0000-4000-8000-000000000099';
const id=n=>'aaaaaaaa-aaaa-4aaa-8aaa-'+String(n).padStart(12,'0');
const object=id(1), book=id(2), plant=id(3), draft=id(4), archived=id(5);
const one=async (db,query,args=[])=>(await db.query(query,args)).rows[0];
const throws=(promise,code)=>assert.rejects(promise,error=>error.code===code);
const admin=db=>db.exec('reset role');
const prepare=async (db,op,slot,expected=null,item=object)=>(await one(db,
  'select public.store_prepare_gallery_photo($1,$2,$3,$4,$5,$6) result',
  [id(op),item,expected,'image/jpeg',1234,slot])).result;
const legacy=async (db,op,expected=cover)=>(await one(db,
  'select public.store_prepare_product_photo($1,$2,$3,$4,$5) result',
  [id(op),object,expected,'image/jpeg',1234])).result;
const publish=async (db,op)=>(await one(db,'select public.store_publish_product_photo($1) result',[id(op)])).result;
const metadata=async (db,ids=[object])=>(await one(db,'select public.store_get_product_photos($1) result',[ids])).result;
const upload=async (db,intent,owner=actor,size=1234)=>db.query(
  'insert into storage.objects(bucket_id,name,owner_id,metadata) values($1,$2,$3,$4)',
  [intent.bucket,intent.path,owner,JSON.stringify({mimetype:'image/jpeg',size})]);
async function catalog(db){
  await db.exec('reset role; set role service_role');
  const result=(await one(db,'select public.store_catalog() products')).products;
  await steward(db); return result;
}
async function setup(t,{beforeMigration}={}){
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
    insert into public.items(id,name,sku,price,stock,scientific_name,archived) values
      ('${object}','Object','001',50.50,'{"hawthorn":3}',null,false),
      ('${book}','Book','002',10,'{}',null,false),
      ('${plant}','Plant','003',10,'{"hawthorn":2}','Plant species',false),
      ('${draft}','Draft','004',10,'{}',null,false),
      ('${archived}','Archived','005',10,'{}',null,true);
    insert into public.store_products(item_id,category,image_url,published,postable) values
      ('${object}','objects','${cover}',true,false),('${book}','books',null,true,true),
      ('${plant}','objects',null,true,false),('${draft}','objects',null,false,false),
      ('${archived}','objects',null,true,false);
    insert into public.commerce_reservations(order_id,item_id,quantity)
      values(gen_random_uuid(),'${object}',1);
    insert into public.stewards(email,role) values('viewer@example.test','viewer');
  `);
  await db.exec(photos);
  await db.query('update private.store_photo_config set public_origin=$1',[origin]);
  if(beforeMigration){await steward(db);await beforeMigration(db);await admin(db);}
  await db.exec(gallery);await steward(db);return db;
}

test('cover and checkout fields survive migration, gallery metadata and ineligible rows are explicit',async t=>{
  const db=await setup(t);
  const [b,o]=await catalog(db);
  assert.deepEqual(b,{id:book,name:'Book',sku:'002',price_cents:1000,category:'books',slug:book,
    description:'',postable:true,stock:null,image_url:null,image_urls:[]});
  assert.deepEqual(o,{id:object,name:'Object',sku:'001',price_cents:5050,category:'objects',slug:object,
    description:'',postable:false,stock:2,image_url:cover,image_urls:[cover]});
  const rows=await metadata(db,[object,book,plant,draft,archived,id(6)]);
  assert.equal(rows.length,6);
  assert.deepEqual(rows.map(r=>r.eligible),[true,true,false,false,false,false]);
  assert.ok(rows.every(r=>r.image_url_2===null && r.image_url_3===null));
  assert.equal((await metadata(db,Array.from({length:1000},(_,n)=>id(n+1)))).length,1000);
  await throws(metadata(db,Array.from({length:1001},(_,n)=>id(n+1))),'22023');
  await throws(db.query('select public.store_catalog()'),'42501');
});

test('legacy published and in-flight operations replay and the old RPC updates only the cover',async t=>{
  let first,second;
  const db=await setup(t,{beforeMigration:async db=>{
    first=await legacy(db,10);await upload(db,first);await publish(db,10);
    second=await legacy(db,11,first.image_url);
  }});
  assert.equal((await legacy(db,10)).slot,1);
  assert.equal((await publish(db,10)).current_image_url,first.image_url);
  assert.equal((await legacy(db,11,first.image_url)).status,'prepared');
  await upload(db,second);assert.equal((await publish(db,11)).slot,1);
  const extra=await prepare(db,12,2);await upload(db,extra);await publish(db,12);
  const third=await legacy(db,13,second.image_url);await upload(db,third);await publish(db,13);
  const [row]=await metadata(db);
  assert.equal(row.image_url,third.image_url);assert.equal(row.image_url_2,extra.image_url);
  assert.equal((await publish(db,10)).current_image_url,third.image_url);
});

test('all three slots, replacements and independent in-flight changes preserve catalogue order',async t=>{
  const db=await setup(t);
  const [before]=await metadata(db);
  const second=await prepare(db,20,2);assert.equal(second.slot,2);
  assert.equal(second.current_image_url,null);assert.equal(second.expected_image_url,null);
  assert.equal(second.product_published,true);assert.deepEqual(await prepare(db,20,2),second);
  await upload(db,second);assert.equal((await prepare(db,20,2)).uploaded,true);
  await publish(db,20);
  const third=await prepare(db,21,3), replacement=await prepare(db,22,2,second.image_url);
  assert.equal(replacement.current_image_url,second.image_url);
  await upload(db,third);await upload(db,replacement);await publish(db,22);await publish(db,21);
  const record=(await catalog(db)).find(r=>r.id===object);
  assert.deepEqual(record.image_urls,[before.image_url,replacement.image_url,third.image_url]);
  assert.equal(record.image_url,cover);assert.equal(record.stock,2);assert.equal(record.price_cents,5050);
  const replay=await publish(db,20);
  assert.equal(replay.current_image_url,replacement.image_url);assert.equal(replay.image_url,second.image_url);
  assert.equal(replay.status,'published');assert.equal(replay.slot,2);assert.equal(replay.uploaded,true);
  assert.deepEqual(await metadata(db),[{...before,image_url_2:replacement.image_url,image_url_3:third.image_url}]);
});

test('rejects slot gaps, invalid positions, reused IDs, direct image changes and ineligible items',async t=>{
  const db=await setup(t);
  for(const slot of [null,0,-1,4,3])await throws(prepare(db,30,slot),'22023');
  await throws(prepare(db,30,2,null,book),'22023');
  for(const item of [plant,draft,archived,id(6)])await throws(prepare(db,30,1,null,item),'22023');
  const second=await prepare(db,30,2);await upload(db,second);await publish(db,30);
  await throws(prepare(db,30,3),'22023');
  await throws(legacy(db,30,null),'22023');
  await throws(prepare(db,31,2),'40001');
  for(const col of ['image_url','image_url_2','image_url_3']){
    await throws(db.query('update public.store_products set '+col+'=$1 where item_id=$2',[cover,book]),'42501');
    await throws(db.query('insert into public.store_products(item_id,category,'+col+') values($1,$2,$3)',[id(6),'objects',cover]),'42501');
  }
  await admin(db);await throws(db.query('update public.store_products set image_url_3=$1 where item_id=$2',[cover,book]),'23514');
});

test('stale upload permissions and stale publishes are independently checked for each slot',async t=>{
  const db=await setup(t);
  const a=await prepare(db,40,2),b=await prepare(db,41,2),c=await prepare(db,42,2);
  await upload(db,a);await upload(db,b);await publish(db,40);
  await throws(publish(db,41),'40001');await throws(upload(db,c),'42501');
  assert.equal((await metadata(db))[0].image_url_2,a.image_url);
  const three=await prepare(db,43,3);await upload(db,three);
  await admin(db);await db.query('update public.store_products set published=false where item_id=$1',[object]);
  await steward(db);await throws(publish(db,43),'22023');
  assert.equal((await metadata(db))[0].image_url_3,null);
});

test('signed-in steward, object ownership, size, type and missing-upload checks still gate gallery publication',async t=>{
  const db=await setup(t);
  await db.exec('reset role; set role anon');await throws(prepare(db,50,2),'42501');
  await steward(db,'viewer@example.test');await throws(prepare(db,50,2),'42501');
  await steward(db,'outsider@example.test');await throws(prepare(db,50,2),'42501');
  await steward(db);
  const intent=await prepare(db,50,2);await throws(publish(db,50),'55000');
  await db.query("select set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:id(98),email:'steward@example.test',role:'authenticated'})]);
  await throws(upload(db,intent),'42501');await throws(prepare(db,50,2),'22023');await throws(publish(db,50),'42501');
  await steward(db);await upload(db,intent,id(98));await throws(publish(db,50),'22023');
  await upload(db,await prepare(db,51,2),actor,123);await throws(publish(db,51),'22023');
  const bad=await prepare(db,52,2);
  await db.query('insert into storage.objects(bucket_id,name,owner_id,metadata) values($1,$2,$3,$4)',
    [bad.bucket,bad.path,actor,JSON.stringify({mimetype:'image/webp',size:1234})]);
  await throws(publish(db,52),'22023');
  assert.equal((await metadata(db))[0].image_url_2,null);
});

test('staging-only probes are rollback-safe, validate real calls and never add objects',async t=>{
  const db=await setup(t);
  const probe=sql('tests/store_product_gallery_readiness.sql');
  await admin(db);
  await assert.rejects(db.exec(probe),/configured staging project/);
  await db.exec('rollback');
  await db.query('update private.store_photo_config set public_origin=$1',['https://iclwvvoarpfmssntkavz.supabase.co']);
  const inventory=async()=>one(db,`select (select jsonb_agg(to_jsonb(i) order by i.id) from public.items i) as items,
    (select jsonb_agg(to_jsonb(p) order by p.item_id) from public.store_products p) as products,
    (select count(*) from private.store_photo_operations) as operations,
    (select count(*) from storage.objects) as objects`);
  const baseline=await inventory();
  const result=(await db.exec(probe)).flatMap(q=>q.rows).find(r=>r.result)?.result;
  assert.equal(result.passed,true);assert.equal(Object.keys(result.checks).length,9);
  assert.ok(Object.values(result.checks).every(Boolean));assert.deepEqual(await inventory(),baseline);
});
