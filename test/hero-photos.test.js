// Run Counter (including its real Supabase adapter) with only the network and
// image conversion replaced. No live writes or credentials.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { JSDOM, VirtualConsole } = require('jsdom');
const read = file => fs.readFileSync(path.join(__dirname,'..',file),'utf8');
const html = read('index.html').replace(/<script src="([^"]+)"><\/script>/g,(_,src)=>{
  const file=src.split('?')[0];
  return ['backend.js','product-photos.js'].includes(file)?'<script>'+read(file)+'</script>':'';
});
const origin='https://counter-test.supabase.co', bucket='shop-hero-photos';
const categories=['objects','books','tools'];
const defaults={
  objects:'https://shop.gardenerandson.com/assets/editorial-stork.jpeg',
  books:'https://shop.gardenerandson.com/assets/editorial-garden-books.jpg',
  tools:'https://etusezzqkjvbyackadag.supabase.co/storage/v1/object/public/store-product-photos/9c97b3ac-2d1d-516f-ac5a-65ce27f09712/8c8c0a7a-89b1-4680-8b70-49a558c4d261.jpg',
};
const ids=Object.fromEntries(categories.map(c=>[c,randomUUID()]));
const images={objects:null,books:null,tools:null};
const publicUrl=file=>origin+'/storage/v1/object/public/'+bucket+'/'+file;
const stored=category=>publicUrl(ids[category]+'/'+randomUUID()+'.jpg');
const metadata=category=>({category,category_id:ids[category],image_url:images[category],eligible:true,published:true});
const calls=[],uploads=[],events=[],errors=[],operations=new Map();
let incomplete=true, lostUpload=true, lostPublish=2, wrongIntent, hidden='', conflict=false;
const api={
  auth:{getSession:async()=>({data:{session:{user:{id:'steward',email:'test@example.invalid'}}}}),onAuthStateChange(){}},
  channel(){return {on(){return this},subscribe(){}}},
  from(){
    return {
      select(){return this},eq(){return this},order(){return this},limit(){return this},range(){return this},
      maybeSingle:async()=>({data:{name:'Auburn',role:'steward'}}),
      then(resolve){resolve({data:[]})},
    };
  },
  async rpc(name,args){
    if(name==='counter_pending_checkouts')return {data:[]};
    calls.push({name,args:structuredClone(args)});
    if(name==='store_get_hero_photos'){
      const rows=args.p_categories.map(metadata).reverse();
      if(incomplete)rows.shift();
      if(hidden)Object.assign(rows.find(r=>r.category===hidden),{eligible:false,published:false});
      return {data:rows};
    }
    const id=args.p_operation_id;
    if(name==='store_prepare_hero_photo'){
      const category=args.p_category, category_id=ids[category], file=category_id+'/'+id+'.jpg';
      if(conflict)return {error:{code:'40001',message:'Slide changed'},status:409};
      if(!operations.has(id))operations.set(id,{
        operation_id:id,category,category_id,bucket,path:file,slot:1,status:'prepared',
        expected_image_url:args.p_expected_image_url,image_url:publicUrl(file),current_image_url:images[category],
        content_type:args.p_content_type,size_bytes:args.p_size_bytes,uploaded:false,product_published:true,
      });
      const op=operations.get(id);
      return {data:{...op,current_image_url:images[category],...wrongIntent}};
    }
    if(name==='store_publish_hero_photo'){
      const op=operations.get(id);
      if(!op?.uploaded)throw Error('Premature publication');
      op.status='published';op.current_image_url=op.image_url;images[op.category]=op.image_url;
      if(lostPublish-->0)throw Error('Network reply lost after commit');
      return {data:{...op}};
    }
    throw Error('Unexpected RPC '+name);
  },
  storage:{from(target){return {async upload(file,blob,opts){
    uploads.push({target,file,blob,opts});
    operations.get(file.split('/')[1].split('.')[0]).uploaded=true;
    if(lostUpload){lostUpload=false;throw Error('Network reply lost after upload')}
    return {data:{path:file}};
  }}}},
};
const virtualConsole=new VirtualConsole();
virtualConsole.on('jsdomError',e=>errors.push(e));
const dom=new JSDOM(html,{
  runScripts:'dangerously',url:'https://counter.example.test/',pretendToBeVisual:true,virtualConsole,
  beforeParse(w){
    w.GS_CONFIG={SUPABASE_URL:origin,SUPABASE_ANON_KEY:'public',REQUIRE_SIGN_IN:true,STUDIOS:[{id:'hawthorn',name:'Auburn'}]};
    w.supabase={createClient:()=>api};
    w.URL.createObjectURL=()=>'blob:'+randomUUID();w.URL.revokeObjectURL=()=>{};
    for(const event of ['gs-plant-photo-published','gs-product-photo-published'])w.addEventListener(event,()=>events.push(event));
  },
});
const w=dom.window,d=w.document,q=selector=>d.querySelector(selector);
const settle=async()=>{await new Promise(resolve=>setImmediate(resolve));if(errors.length)throw errors[0]};
const click=node=>{assert(node,'Missing control');assert.equal(node.disabled,false);node.click()};
const home=()=>click(q('[data-stock-filter="homepage"]'));
const card=category=>q('[data-hero-photo="'+category+'"]');
const action=(category,name)=>card(category).querySelector('[data-photo-action="'+name+'"]');
const current=category=>card(category).querySelector('img').src;
const preview=category=>card(category).querySelector('figure+figure img')?.src;
async function choose(category){
  const file=new w.File(['full image'],'photo.jpg',{type:'image/jpeg'});
  const input=card(category).querySelector('input[type=file]:not([capture])');
  Object.defineProperty(input,'files',{value:[file]});
  input.dispatchEvent(new w.Event('change'));await settle();
  assert.match(card(category).textContent,/Preview only/);assert.match(preview(category),/^blob:/);
}
async function publish(category){click(action(category,'publish'));await settle()}
(async()=>{
  try{
    await settle();
    w.GSProductPhotos.resizeImage=async()=>({blob:new w.Blob(['jpeg'],{type:'image/jpeg'})});
    const db=await w.claude.use('db');
    click(q('[data-view=stock]'));assert.equal(calls.length,0);
    assert.equal(q('[data-stock-filter="homepage"]').textContent,'Shop homepage');
    home();home();await settle();
    assert.deepEqual(calls,[{name:'store_get_hero_photos',args:{p_categories:categories}}]);
    assert.deepEqual(Array.from(d.querySelectorAll('.homepage-photos h3'),el=>el.textContent),['Objects','Books','Tools']);
    assert.match(q('#app').textContent,/centre.*phones.*wider screens/);
    assert.equal(q('[data-photo-slot], [data-product-photo], [data-plant-photo], #itemFind, #startCount'),null);
    assert(!action('tools','library'),'Missing metadata must not be treated as an empty override');
    assert(action('objects','library'));assert(action('books','library'));
    incomplete=false;click(action('tools','reload'));await settle();
    for(const category of categories){
      assert.equal(current(category),defaults[category]);assert.equal(card(category).querySelector('input[capture]').getAttribute('capture'),'environment');
      assert.equal(action(category,'library').textContent,'Add image');
      assert.equal(action(category,'camera').textContent,'Take photo');
      assert(!action(category,'publish'));
      const input = action(category,'library').closest('section').querySelector('input[type=file]:not([capture])');
      let picked = false;
      input.addEventListener('click', e=>{e.preventDefault();picked=true;},{once:true});
      action(category,'library').click();
      assert(picked,'Add image opens the image picker without publishing');
    }
    await choose('books');await choose('objects');
    const booksDraft=preview('books');
    click(action('objects','cancel'));assert.equal(preview('books'),booksDraft);
    assert.equal(current('objects'),defaults.objects);assert.equal(operations.size,0);assert.equal(uploads.length,0);
    const booksCard=card('books');await db.collection('items').refresh();await settle();
    assert.equal(card('books'),booksCard,'Stock snapshots must not remount an active editor');
    click(q('[data-view=sale]'));click(q('[data-view=stock]'));await settle();
    assert.equal(preview('books'),booksDraft);assert.equal(action('books','publish').textContent,'Publish photo');
    await publish('books');
    assert.equal(action('books','publish').textContent,'Retry same photo');assert(action('books','cancel').disabled);
    assert.equal(uploads.length,1);assert.equal(operations.size,1);
    const newer=images.books=stored('books');
    await publish('books');assert.equal(uploads.length,1);assert.equal(operations.size,1);
    assert.equal(current('books'),newer);assert.match(card('books').textContent,/another steward/);
    assert.equal(current('objects'),defaults.objects);assert.equal(current('tools'),defaults.tools);
    await choose('books');assert.equal(action('books','publish').textContent,'Replace photo');
    await publish('books');assert.equal(current('books'),images.books);assert.notEqual(images.books,newer);
    const prepares=()=>calls.filter(c=>c.name==='store_prepare_hero_photo').map(c=>c.args);
    assert.equal(prepares().at(-1).p_expected_image_url,newer);
    assert(prepares().slice(0,-1).every(args=>args.p_expected_image_url===null),'The static fallback must not be used as a stored URL');
    assert(prepares().every(args=>!('p_slot' in args)&&!('p_item_id' in args)&&!('p_species' in args)));
    await choose('objects');await choose('tools');
    const toolsDraft=preview('tools');await publish('objects');
    assert.equal(current('objects'),images.objects);assert.equal(preview('tools'),toolsDraft);
    assert.match(card('objects').textContent,/Photo published/);
    conflict=true;images.tools=stored('tools');await publish('tools');assert(action('tools','reload'));
    assert.equal(uploads.length,3);conflict=false;click(action('tools','reload'));await settle();
    assert.equal(current('tools'),images.tools);assert.equal(preview('tools'),undefined);
    await choose('tools');await publish('tools');assert.equal(current('tools'),images.tools);
    assert.equal(uploads.length,4);assert.deepEqual(events,[]);
    for(const upload of uploads){
      assert.equal(upload.target,bucket);assert.equal(upload.opts.upsert,false);assert.equal(upload.blob.type,'image/jpeg');
      assert.equal(upload.opts.contentType,'image/jpeg');assert(Object.values(ids).includes(upload.file.split('/')[0]));
    }
    assert(calls.every(c=>['store_get_hero_photos','store_prepare_hero_photo','store_publish_hero_photo'].includes(c.name)));
    hidden='books';click(q('[data-stock-filter=all]'));home();await settle();
    assert(!action('books','library'));assert(action('tools','library'));assert(action('objects','library'));
    const change={categoryId:ids.tools,slot:1,blob:{type:'image/jpeg',size:50},expectedImageUrl:images.tools};
    const invalid=e=>e.code==='invalid_argument', unavailable=e=>e.code==='unavailable';
    const count=calls.length;
    await assert.rejects(()=>db.getHeroPhoto('unknown'),invalid);
    for(const bad of [{categoryId:null},{slot:2},{expectedImageUrl:images.books},{blob:{type:'image/png',size:50}}]){
      await assert.rejects(()=>db.publishHeroPhoto('tools',{...change,...bad,operationId:randomUUID()}),invalid);
    }
    assert.equal(calls.length,count);
    for(wrongIntent of [{category:'books'},{category_id:ids.books},{slot:2},{bucket:'store-product-photos'},{path:'invalid.jpg'},
      {expected_image_url:null},{image_url:images.tools},{current_image_url:images.books}]){
      await assert.rejects(()=>db.publishHeroPhoto('tools',{...change,operationId:randomUUID()}),unavailable);
    }
    assert.equal(uploads.length,4);
    const isolated=d.createElement('section');
    w.GSProductPhotos.mount(isolated,{hero:'tools',db,canWrite:false});assert(isolated.hidden);
    w.GSProductPhotos.mount(isolated,{hero:'other',db,canWrite:true});assert(isolated.hidden);
    console.log('PASS Shop homepage: exact fallbacks, one metadata call, independent draft previews, explicit publication, replacement, stale edits, retry/replay, isolated storage and rejected cross-category responses.');
  } finally {dom.window.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
