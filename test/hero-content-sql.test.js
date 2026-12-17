const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {database,steward}=require('./atomic-test-database');
const sql=name=>fs.readFileSync(path.join(__dirname,'../supabase',name),'utf8');
const photos=sql('migrations/20261213062353_store_product_photos.sql');
const covers=sql('migrations/20261217002213_shop_hero_photos.sql');
const content=sql('migrations/20261217003854_shop_hero_content.sql');
const readiness=sql('tests/shop_hero_content_readiness.sql');
const origin='https://abcdefghijklmnopqrst.supabase.co';
const admin=db=>db.exec('reset role');
const anonymous=db=>db.exec('reset role; set role anon');
const read=async db=>(await db.query('select public.shop_hero_content() as slides')).rows[0].slides;
const publish=async (db,key,rev,fields)=>(await db.query(
  'select public.store_publish_hero_content($1,$2,$3) as slides',[key,rev,JSON.stringify(fields)])).rows[0].slides;
const fieldsOf=({category,revision,...fields})=>fields;
const invalid=promise=>assert.rejects(promise,{code:'22023',message:'HERO_CONTENT_INVALID'});
const conflict=promise=>assert.rejects(promise,{code:'40001',message:'HERO_CONTENT_CONFLICT'});
const denied=promise=>assert.rejects(promise,{code:'42501'});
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
  `);
  await db.exec(photos);
  await db.query('update private.store_photo_config set public_origin=$1',[origin]);
  await db.exec(covers);
  await db.exec(content);await steward(db);return db;
}

test('all three default panels are visible without published photos or stock',async t=>{
  const db=await setup(t);await anonymous(db);
  const shared={revision:0,footnote:'Selected by Tyson & Natasha',foreground:'#3d4535'};
  assert.deepEqual((await db.query('select public.shop_hero_photos() as covers')).rows[0].covers,[]);
  assert.deepEqual(await read(db),[
    {...shared,category:'objects',eyebrow:'The Heirloom collection',title:'Objects',emphasis:'with a past.',
      description:'A concrete bird beside the pond. A cast-iron urn spilling over with ferns. Old garden pieces, gathered one at a time.',
      button_label:'Shop objects',background:'#fff0dc'},
    {...shared,category:'books',eyebrow:'The garden library',title:'Books to',emphasis:'get lost in.',
      description:'A year in the life of a garden, a whole volume on violets. Our shelves at Auburn are full of other gardeners’ discoveries.',
      button_label:'Shop books',background:'#d2dfc4'},
    {...shared,category:'tools',eyebrow:'From the potting bench',title:'Tools to',emphasis:'put to work.',
      description:'Japanese secateurs for a clean cut, shears for the hedge and a steel toolbox to carry it all down the garden path.',
      button_label:'Shop tools',background:'#e7b79e'}
  ]);
});

test('stewards and admins may publish, but direct writes, anonymous and revoked accounts are blocked',async t=>{
  const db=await setup(t);
  const fields={...fieldsOf((await read(db))[0]),title:'New objects'};
  await anonymous(db);
  await denied(publish(db,'objects',0,fields));
  await denied(db.query("select private.store_publish_hero_content('objects',0,'{}')"));
  await denied(db.query('delete from private.shop_hero_content'));
  await steward(db,'outsider@example.test');await denied(publish(db,'objects',0,fields));
  await steward(db);await denied(db.query('update private.shop_hero_content set revision=24'));
  await denied(db.query('delete from private.shop_hero_content'));
  assert.equal((await publish(db,'objects',0,fields))[0].revision,1);
  await admin(db);await db.exec("update public.stewards set role='viewer' where email='steward@example.test'");
  await steward(db);await denied(publish(db,'objects',1,fields));
  await admin(db);await db.exec("update public.stewards set role='admin' where email='steward@example.test'");
  await steward(db);assert.equal((await publish(db,'objects',1,{...fields,title:'Old objects'}))[0].revision,2);
});

test('per-panel revision locks, retries and migration reapplication preserve the latest changes',async t=>{
  const db=await setup(t);
  const [objects,books,tools]=await read(db);
  const first={...fieldsOf(books),title:'In the library',eyebrow:'',emphasis:'',description:'',footnote:''};
  const saved=[{...first,category:'books',revision:1}];
  assert.deepEqual(await publish(db,'books',0,first),saved);
  assert.deepEqual(await publish(db,'books',0,first),saved);
  assert.deepEqual(await publish(db,'books',1,first),saved);
  await conflict(publish(db,'books',0,fieldsOf(books)));
  await conflict(publish(db,'books',2,first));
  const second={...first,title:'A shelf of books'};
  await publish(db,'books',1,second);
  await conflict(publish(db,'books',0,first));await conflict(publish(db,'books',0,second));
  const nextTools={...fieldsOf(tools),button_label:'Browse tools'};
  await publish(db,'tools',0,nextTools);
  await admin(db);await db.exec(content);await anonymous(db);
  assert.deepEqual(await read(db),[objects,{...second,category:'books',revision:2},{...nextTools,category:'tools',revision:1}]);
  await denied(publish(db,'books',2,first));
});

test('only eight string fields are allowed and all six copy limits and plain-text rules are enforced',async t=>{
  const db=await setup(t);
  const [objects]=await read(db),fields=fieldsOf(objects);
  const save=delta=>publish(db,'objects',0,{...fields,...delta});
  for(const key of [null,'','Objects','plants','books '])await invalid(publish(db,key,0,fields));
  for(const rev of [-1,null])await invalid(publish(db,'objects',rev,fields));
  for(const shape of [null,{},[],true,'plain',objects])await invalid(publish(db,'objects',0,shape));
  await invalid(save({url:'https://example.com'}));
  for(const key of Object.keys(fields)){
    const fewer={...fields};delete fewer[key];
    await invalid(publish(db,'objects',0,fewer));await invalid(save({[key]:null}));
  }
  for(const bad of [true,1,{},[],['title'],'',' ','\u00a0\u200b'])await invalid(save({title:bad}));
  await invalid(save({button_label:'  '}));
  for(const bad of ['<i>title</i>','a > b','a\nb','line\rbreak','\tindent','\x01','\x7f','\u0085','\u2028','\u2029'])
    await invalid(save({description:bad}));
  const max={eyebrow:45,title:32,emphasis:32,description:220,button_label:28,footnote:60};
  const boundary={};
  for(const [key,size] of Object.entries(max)){
    await invalid(save({[key]:'x'.repeat(size+1)}));boundary[key]='é'.repeat(size);
  }
  assert.deepEqual(await save(boundary),[{...objects,...boundary,revision:1}]);
});

test('six-digit colours obey the WCAG 4.5 threshold in both directions, without rounding up',async t=>{
  const db=await setup(t);
  const fields=fieldsOf((await read(db))[0]);
  const save=(background,foreground,rev=0)=>publish(db,'objects',rev,{...fields,background,foreground});
  for(const bad of ['#fff','000000','#000000ff','#GGGGGG','#000000 ','var(--green)']){
    await invalid(save(bad,'#ffffff'));await invalid(save('#ffffff',bad));
  }
  await invalid(save('#ffffff','#777777'));await invalid(save('#777777','#ffffff'));
  await invalid(save('#ffffff','#ff0000'));await invalid(save('#000000','#0000ff'));
  const [first]=await save('#FFFFFF','#767676');
  assert.equal(first.background,'#ffffff');
  assert.equal((await save('#767676','#FFFFFF',1))[0].foreground,'#ffffff');
  assert.equal((await save('#000000','#00FF00',2))[0].foreground,'#00ff00');
});

test('staging probe is origin-bound and rolls back every simulated update',async t=>{
  const db=await setup(t);
  await publish(db,'objects',0,{...fieldsOf((await read(db))[0]),title:'Already edited'});
  const before=await read(db);
  await admin(db);
  await assert.rejects(db.exec(readiness),/configured staging project/);await db.exec('rollback');
  await db.query('update private.store_photo_config set public_origin=$1',['https://iclwvvoarpfmssntkavz.supabase.co']);
  const result=(await db.exec(readiness)).flatMap(q=>q.rows).find(r=>r.result)?.result;
  assert.equal(result.passed,true);assert.equal(Object.keys(result.checks).length,6);
  assert.ok(Object.values(result.checks).every(Boolean));
  assert.deepEqual(await read(db),before);
});
