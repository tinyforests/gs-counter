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
const migration=sql('migrations/20261217014713_plant_size_photos.sql');
const seed=fs.readFileSync(path.join(__dirname,'../scripts/seed-fmeg-plants.sql'),'utf8');
const identity=sql('migrations/20261208205538_fmeg_plant_identity.sql');
const stage='https://iclwvvoarpfmssntkavz.supabase.co',live='https://etusezzqkjvbyackadag.supabase.co';
// Published URL components only. Simulate the reviewed images in local Storage.
const reviewed=[
  ['Bulbine bulbosa','b0399018-06da-4582-98e1-736314227233','90e4bc9b-008b-4abb-978b-64a37a8ad0d0','62313660-7ae1-4d4a-9c1f-ba6b2f26c3de'],
  ['Brachyscome multifida','c6f923f5-2341-4031-a138-f9a4c8510560','103b9b7e-5d7d-47b7-9199-5aba29c21ab5'],
  ['Indigofera australis','6080e836-d89a-4186-b5c4-4dc172f9d76f','e7203b72-3df0-408e-a0c3-055ecee5d1a1'],
  ['Themeda triandra','3ac4d4dc-6121-4312-b17e-27d8411b477f','e5fde70a-b9ee-4e88-817b-6c4436a0cc5a','07dc6ba2-39a8-428d-bbfe-3a2251bb2d76'],
];
const prior=async (db,operation,species,slot,expected=null)=>(await one(db,
  "select public.store_prepare_plant_photo($1,$2,$3,'image/jpeg',1234,$4) result",
  [operation,species,expected,slot])).result;
const prepare=async (db,op,item,slot=1,{expected=null,mime='image/jpeg',size=1234}={})=>(await one(db,
  'select public.store_prepare_plant_size_photo($1,$2,$3,$4,$5,$6) result',
  [id(op),item,expected,mime,size,slot])).result;
const publish=async (db,op)=>(await one(db,'select public.store_publish_plant_photo($1) result',
  [typeof op==='number'?id(op):op])).result;
const metadata=async (db,ids)=>(await one(db,'select public.store_get_plant_size_photos($1) result',[ids])).result;
const legacy=async db=>(await one(db,'select public.plant_species_gallery() images')).images;
const itemId=async (db,size,species=name)=>(await one(db,
  'select id from public.items where scientific_name=$1 and plant_size=$2',[species,size])).id;
const upload=async (db,intent,{owner=actor,size=1234,mime='image/jpeg',bucket=intent.bucket}={})=>db.query(
  'insert into storage.objects(bucket_id,name,owner_id,metadata) values($1,$2,$3,$4)',
  [bucket,intent.path,owner,JSON.stringify({mimetype:mime,size})]);
const publicGallery=async db=>(await one(db,'select public.plant_size_gallery() images')).images;
const anonymous=db=>db.exec('reset role; set role anon');
const snapshot=async db=>one(db,`select
  (select jsonb_agg(to_jsonb(i) order by i.id) from public.items i) as items,
  (select jsonb_agg(to_jsonb(p) order by p.item_id) from public.store_products p) as products,
  (select count(*) from private.store_photo_operations) as shop_photo_operations,
  (select count(*) from public.sales) as sales`);
async function setup(t,{seeded=true,project=origin}={}){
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

    insert into public.stewards(email,role) values('viewer@example.test','viewer');
  `);
  await db.exec(identity);
  await db.exec(photos);
  await db.query('update private.store_photo_config set public_origin=$1',[project]);
  await db.exec(gallery);await db.exec(plantMigration);
  if(seeded)await db.exec(seed);
  return db;
}
async function inheritedPhotos(db){
  for(const [species,galleryId,...ops] of reviewed){
    await admin(db);
    await db.query('update private.plant_photo_species set species_id=$1 where scientific_name=$2',[galleryId,species]);
    await steward(db);
    if(species==='Themeda triandra'){
      const old=await prior(db,id(900),species,1);
      await upload(db,old);await publish(db,900);
    }
    for(const [n,op] of ops.entries()){
      const expected=species==='Themeda triandra' && n===0
        ?live+'/storage/v1/object/public/plant-species-photos/'+galleryId+'/'+id(900)+'.jpg':null;
      const intent=await prior(db,op,species,n+1,expected);
      await upload(db,intent);await publish(db,op);
    }
  }
  await admin(db);
}
test('approved production galleries migrate with the same storage, history and order and no Tubestock copies',async t=>{
  const db=await setup(t,{project:live});await inheritedPhotos(db);
  const before=await snapshot(db),original=await legacy(db);
  const files=async()=>one(db,"select jsonb_agg(to_jsonb(o) order by o.id) as files from storage.objects o");
  const beforeFiles=await files();
  await db.exec(migration);
  assert.deepEqual(await files(),beforeFiles);assert.deepEqual(await snapshot(db),before);
  assert.equal(original.length,4);
  assert.equal((await one(db,'select count(distinct item_id)::int n from private.plant_photo_species')).n,680);
  assert.equal((await one(db,'select count(*)::int n from private.plant_photo_operations')).n,7);
  await anonymous(db);assert.deepEqual(await legacy(db),[]);
  assert.deepEqual(await publicGallery(db),original.map(row=>({...row,plant_size:'14cm'})));
  await steward(db);
  for(const [species,galleryId,...ops] of reviewed){
    const pot=await itemId(db,'14cm',species),tube=await itemId(db,'tubestock',species);
    const [p]=await metadata(db,[pot]),[u]=await metadata(db,[tube]);
    assert.notEqual(p.species_id,u.species_id);assert.equal(p.species_id,galleryId);
    assert.equal(u.image_url,null);assert.equal(u.image_url_2,null);assert.equal(u.image_url_3,null);
    for(const [n,op] of ops.entries()){
      const replay=await publish(db,op);
      assert.equal(replay.status,'published');assert.equal(replay.plant_size,'14cm');assert.equal(replay.item_id,pot);
      assert.equal(replay.image_url,replay.current_image_url);assert.equal(replay.slot,n+1);
    }
  }
  const old=await publish(db,900);assert.notEqual(old.current_image_url,old.image_url);
  await throws(prior(db,id(2),name,1),'22023');
  await throws(db.query('select public.store_get_plant_photos()'),'22023');
});

test('an empty staging database gets inert galleries without creating any inventory',async t=>{
  const db=await setup(t,{seeded:false,project:stage});
  await db.exec(migration);
  assert.equal((await one(db,'select count(*)::int n from private.plant_photo_species where item_id is null')).n,680);
  assert.equal((await one(db,'select count(*)::int n from public.items')).n,0);
  await steward(db);assert.deepEqual(await publicGallery(db),[]);
  await throws(prepare(db,10,id(11)),'22023');
  assert.deepEqual(await metadata(db,[id(11)]),[{
    item_id:id(11),species:null,plant_size:null,species_id:null,published:false,eligible:false,
    image_url:null,image_url_2:null,image_url_3:null
  }]);
});

test('all 680 item bindings resolve by exact identity regardless of stock, price or editable label',async t=>{
  const db=await setup(t);
  const pot=await itemId(db,'14cm'),tube=await itemId(db,'tubestock');
  await db.query("update public.items set name='Label changed',price=32,stock='{\"hawthorn\":0}' where id=$1",[pot]);
  await db.exec(migration);await steward(db);
  const items=(await db.query('select id,scientific_name,plant_size from public.items order by id')).rows;
  const received=await metadata(db,items.map(i=>i.id));
  assert.equal(received.length,2*fmeg.plants.length);
  assert.equal(new Set(received.map(r=>r.species_id)).size,680);
  assert.deepEqual(received.map(r=>[r.item_id,r.species,r.plant_size]),
    items.map(i=>[i.id,i.scientific_name,i.plant_size]));
  assert.ok(received.every(r=>r.eligible && r.published && r.image_url===null));
  assert.equal((await metadata(db,[pot,tube,pot])).length,2);
  for(const ids of [null,[],[pot,null],Array(1001).fill(pot),[[pot]]])await throws(metadata(db,ids),'22023');
});

test('two independent three-photo galleries, replacements, exact replay and cross-size conflicts',async t=>{
  const db=await setup(t);await db.exec(migration);
  const pot=await itemId(db,'14cm'),tube=await itemId(db,'tubestock'),before=await snapshot(db);
  await steward(db);
  const [p]=await metadata(db,[pot]),[u]=await metadata(db,[tube]);
  const expected=[[],[]];
  for(const slot of [1,2,3]){
    const a=await prepare(db,slot,pot,slot),b=await prepare(db,slot+3,tube,slot);
    assert.equal(a.item_id,pot);assert.equal(a.plant_size,'14cm');assert.equal(a.species_id,p.species_id);
    assert.equal(b.item_id,tube);assert.equal(b.plant_size,'tubestock');assert.equal(b.species_id,u.species_id);
    assert.equal(a.path,p.species_id+'/'+id(slot)+'.jpg');assert.equal(b.path,u.species_id+'/'+id(slot+3)+'.jpg');
    assert.deepEqual(await prepare(db,slot,pot,slot),a);
    await throws(prepare(db,slot,tube,slot),'22023');
    await throws(upload(db,{...a,path:u.species_id+'/'+id(slot)+'.jpg'}),'42501');
    await upload(db,b);await upload(db,a);await publish(db,slot+3);await publish(db,slot);
    expected[0].push(a.image_url);expected[1].push(b.image_url);
  }
  const stale=await prepare(db,7,tube,2,{expected:expected[1][1]});
  const fresh=await prepare(db,8,tube,2,{expected:expected[1][1]});
  const blocked=await prepare(db,9,tube,2,{expected:expected[1][1]});
  await upload(db,stale);await upload(db,fresh);
  const saved=await publish(db,8);assert.deepEqual(await publish(db,8),saved);
  await throws(publish(db,7),'40001');await throws(upload(db,blocked),'42501');
  assert.equal((await publish(db,5)).current_image_url,saved.image_url);expected[1][1]=saved.image_url;
  await anonymous(db);
  assert.deepEqual(await publicGallery(db),[
    {scientific_name:name,plant_size:'14cm',image_urls:expected[0]},
    {scientific_name:name,plant_size:'tubestock',image_urls:expected[1]}
  ]);
  await admin(db);assert.deepEqual(await snapshot(db),before);
});

test('archived, relabelled, hidden and recreated items cannot claim or leak prior uploads',async t=>{
  const db=await setup(t);await db.exec(migration);const pot=await itemId(db,'14cm');await steward(db);
  const intent=await prepare(db,11,pot);await upload(db,intent);await publish(db,11);
  const next=await prepare(db,12,pot,2);await upload(db,next);
  const nextUpload=await prepare(db,13,pot,2);
  const change=async query=>{await admin(db);await db.query(query,[pot]);await steward(db)};
  await change('update private.plant_photo_species set published=false where item_id=$1');
  const [hidden]=await metadata(db,[pot]);
  assert.equal(hidden.species_id,intent.species_id);assert.equal(hidden.eligible,false);
  assert.equal(hidden.image_url,null);assert.equal(hidden.published,false);
  await throws(publish(db,12),'22023');await throws(upload(db,nextUpload),'42501');
  await change('update private.plant_photo_species set published=true where item_id=$1');
  for(const patch of ["plant_size='14cm '","plant_size='14cm',scientific_name='New name'","archived=true"]){
    await change('update public.items set '+patch+' where id=$1');
    const [row]=await metadata(db,[pot]);
    assert.equal(row.species_id,null);assert.equal(row.eligible,false);assert.equal(row.image_url,null);
    await throws(prepare(db,14,pot,2),'22023');await throws(upload(db,nextUpload),'42501');
    await throws(publish(db,12),'22023');assert.equal((await publish(db,11)).product_published,false);
    await anonymous(db);assert.deepEqual(await publicGallery(db),[]);
    assert.deepEqual((await db.query('select scientific_name,plant_size,image_urls from private.plant_photo_species')).rows,[]);
    await steward(db);
  }
  await admin(db);
  await db.query("insert into public.items(id,name,scientific_name,plant_size,price) values($1,$2,$2,'14cm',20)",[id(99),name]);
  await steward(db);await throws(prepare(db,18,id(99)),'22023');
  assert.equal((await metadata(db,[id(99)]))[0].eligible,false);
});

test('anonymous and read-only roles cannot edit, and uploads still require the right actor, file and slot order',async t=>{
  const db=await setup(t);await db.exec(migration);const tube=await itemId(db,'tubestock');
  await anonymous(db);
  await throws(metadata(db,[tube]),'42501');await throws(prepare(db,20,tube),'42501');await throws(publish(db,20),'42501');
  await throws(db.query('select item_id from private.plant_photo_species'),'42501');
  await throws(db.query('select species_id from private.plant_photo_species'),'42501');
  await throws(db.query('select * from private.plant_photo_operations'),'42501');
  await steward(db,'viewer@example.test');await throws(metadata(db,[tube]),'42501');await throws(prepare(db,20,tube),'42501');
  await steward(db);
  for(const slot of [null,0,2,3,4])await throws(prepare(db,20,tube,slot),'22023');
  await throws(prepare(db,20,tube,1,{mime:'image/png'}),'22023');
  await throws(prepare(db,20,tube,1,{size:5242881}),'22023');
  const intent=await prepare(db,20,tube);
  await throws(publish(db,20),'55000');
  await db.query("select set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:id(98),email:'steward@example.test',role:'authenticated'})]);
  await throws(upload(db,intent),'42501');await throws(prepare(db,20,tube),'22023');await throws(publish(db,20),'42501');
  await steward(db);await upload(db,intent,{owner:id(98)});await throws(publish(db,20),'22023');
  await upload(db,await prepare(db,21,tube),{size:111});await throws(publish(db,21),'22023');
  await upload(db,await prepare(db,22,tube),{mime:'image/webp'});await throws(publish(db,22),'22023');
  await throws(db.query('update private.plant_photo_species set image_urls=array[]::text[]'),'42501');
  assert.deepEqual(await publicGallery(db),[]);
});

test('unreviewed, changed or pending images and missing production bindings roll back the entire migration',async t=>{
  const db=await setup(t,{project:live});await inheritedPhotos(db);
  const fail=async message=>{
    await assert.rejects(db.exec(migration),message);await db.exec('rollback');
    assert.equal((await one(db,"select to_regprocedure('public.plant_size_gallery()') as rpc")).rpc,null);
  };
  const pot=await itemId(db,'14cm',other);
  await db.query('update public.items set archived=true where id=$1',[pot]);
  await fail(/missing Counter plant variants/);
  await db.query('update public.items set archived=false where id=$1',[pot]);
  await db.query("update private.plant_photo_species set image_urls[1]='https://example.test/new.jpg' where scientific_name='Themeda triandra'");
  await fail(/Confirm the size/);
  const [,key,op]=reviewed.find(([species])=>species==='Themeda triandra');
  await db.query("update private.plant_photo_species set image_urls[1]=$1 where scientific_name='Themeda triandra'",
    [live+'/storage/v1/object/public/plant-species-photos/'+key+'/'+op+'.jpg']);
  await steward(db);const extra=await prior(db,id(31),name,1);await admin(db);
  await fail(/pending plant uploads/);
  await steward(db);await upload(db,extra);await publish(db,31);await admin(db);
  await fail(/Confirm the size/);assert.equal((await legacy(db)).length,reviewed.length+1);
});
