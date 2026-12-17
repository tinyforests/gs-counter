// Real Counter markup, species list, editor and client against a local Supabase
// fixture. Botanical references never count as studio photos.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { JSDOM, VirtualConsole } = require('jsdom');
const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const html = read('index.html').replace(/<script src="([^"]+)"><\/script>/g, (_, src) => {
  const file = src.split('?')[0];
  return ['backend.js','plant-species.js','plant-picker.js','product-photos.js'].includes(file) ? '<script>' + read(file) + '</script>' : '';
});
const targetName = 'Acacia longifolia var. sophorae', otherName = 'Acacia sophorae';
const catalogue = JSON.parse(read('data/fmeg-species.json'));
const variants = catalogue.plants.flatMap(({scientificName},index)=>catalogue.formats.map(({id:size,label,price},n)=>({
  id:randomUUID(), sku:scientificName===targetName?'512'+n:String(1000+index*2+n), scientific_name:scientificName,
  name:scientificName+' · '+label, plant_size:size, price, stock:n?{hawthorn:0}:{},
})));
const byId=new Map(variants.map(i=>[i.id,i]));
const item=(name,size)=>variants.find(i=>i.scientific_name===name && i.plant_size===size).id;
const target=item(targetName,'tubestock'),pot=item(targetName,'14cm');
const other=item(otherName,'tubestock'),otherPot=item(otherName,'14cm');
const grass=item('Themeda triandra','14cm'),grassTube=item('Themeda triandra','tubestock');
const original = structuredClone(variants);
const origin = 'https://counter-test.supabase.co', bucket='plant-species-photos';
const publicUrl = file => origin+'/storage/v1/object/public/'+bucket+'/'+file;
const operations=new Map(), ids=new Map(), galleries=new Map();
const calls=[], uploads=[], events=[], errors=[];
let galleryReads=0;
let breakBatch=true, loseUpload=true, losePublish=2, wrongIntent, conflict=false, hidden=false;
function metadata(item_id) {
  const variant=byId.get(item_id);
  if (!variant) return {item_id, species:null,plant_size:null,species_id:null,image_url:null,image_url_2:null,image_url_3:null,published:false,eligible:false};
  if (!ids.has(item_id)) ids.set(item_id,randomUUID());
  const [image_url,image_url_2,image_url_3] = galleries.get(item_id) || [null,null,null];
  const published=!(hidden && item_id===other);
  return {item_id,species:variant.scientific_name,plant_size:variant.plant_size,
    species_id:ids.get(item_id),image_url,image_url_2,image_url_3,published,eligible:published};
}
const existing=metadata(grass);
galleries.set(grass,[publicUrl(existing.species_id+'/'+randomUUID()+'.jpg'),null,null]);
const api = {
  auth:{getSession:async()=>({data:{session:{user:{id:'steward',email:'test@example.invalid'}}}}),onAuthStateChange(){}},
  channel(){return {on(){return this},subscribe(){}}},
  from(table) {
    return {
      select(){return this}, eq(){return this}, order(){return this}, limit(){return this},
      range(first,last){return {data:table==='items'?variants.slice(first,last+1):[]}},
      maybeSingle:async()=>({data:{name:'Auburn',role:'steward'}}),
      then(resolve){resolve({data:table==='items'?variants:[]})},
    };
  },
  async rpc(name,args) {
    if(name==='counter_pending_checkouts')return {data:[]};
    if(name==='plant_size_gallery'){
      galleryReads++;
      return {data:Array.from(galleries,([id,urls])=>({scientific_name:byId.get(id).scientific_name,
        plant_size:byId.get(id).plant_size,image_urls:urls.filter(Boolean)}))};
    }
    calls.push({name,args:structuredClone(args)});
    if(name==='store_get_plant_size_photos'){
      const rows=args.p_item_ids.map(metadata).reverse();
      if(breakBatch && rows.length===80) rows.pop();
      return {data:rows};
    }
    const id=args.p_operation_id;
    if(name==='store_prepare_plant_size_photo'){
      if(conflict)return {error:{code:'40001',message:'Plant photo changed'},status:409};
      const {item_id,species,plant_size,species_id}=metadata(args.p_item_id), file=species_id+'/'+id+'.jpg';
      if(!operations.has(id)) operations.set(id,{
        item_id,species,plant_size,species_id,operation_id:id,slot:args.p_slot,bucket,path:file,
        expected_image_url:args.p_expected_image_url,current_image_url:args.p_expected_image_url,
        image_url:publicUrl(file),content_type:args.p_content_type,size_bytes:args.p_size_bytes,
        product_published:true,uploaded:false,status:'prepared',
      });
      return {data:{...operations.get(id),...wrongIntent}};
    }
    if(name==='store_publish_plant_photo'){
      const op=operations.get(id);
      if(!op.uploaded)throw Error('Premature publication');
      const urls=galleries.get(op.item_id)||[null,null,null];
      urls[op.slot-1]=op.image_url; galleries.set(op.item_id,urls);
      op.status='published';op.current_image_url=op.image_url;
      if(losePublish-->0)throw Error('Network reply lost after commit');
      return {data:{...op}};
    }
    throw Error('Unexpected RPC '+name);
  },
  storage:{from(targetBucket){return {async upload(file,blob,opts){
    uploads.push({targetBucket,file,blob,opts});
    operations.get(file.split('/')[1].split('.')[0]).uploaded=true;
    if(loseUpload){loseUpload=false;throw Error('Network reply lost after upload')}
    return {data:{path:file}};
  }}}},
};
const virtualConsole=new VirtualConsole();
virtualConsole.on('jsdomError',e=>errors.push(e));
const dom=new JSDOM(html,{
  runScripts:'dangerously',url:'https://counter.example.test/',pretendToBeVisual:true,virtualConsole,
  beforeParse(w) {
    w.GS_CONFIG={SUPABASE_URL:origin,SUPABASE_ANON_KEY:'public',REQUIRE_SIGN_IN:true,STUDIOS:[{id:'hawthorn',name:'Auburn'}]};
    w.supabase={createClient:()=>api};
    w.URL.createObjectURL=()=>'blob:draft';w.URL.revokeObjectURL=()=>{};
    w.addEventListener('gs-plant-photo-published',e=>events.push({...e.detail}));
    w.addEventListener('gs-product-photo-published',()=>errors.push(Error('Plant upload emitted a shop event')));
  },
});
const w=dom.window, d=w.document, q=selector=>d.querySelector(selector);
const settle=async()=>{await new Promise(resolve=>setImmediate(resolve));if(errors.length)throw errors[0]};
const click=selector=>{const node=q(selector);assert(node,selector);assert.equal(node.disabled,false,selector);node.click()};
const filter=value=>click('[data-stock-filter="'+value+'"]');
const rows=()=>Array.from(d.querySelectorAll('.photo-item'),row=>row.dataset.open);
const count=()=>parseInt(q('#photoQueueCount').textContent,10);
const action=name=>'[data-photo-action="'+name+'"]';
const open=async name=>{click('.photo-item[data-open="'+name+'"]');await settle()};
function search(value){
  const input=q('#itemFind');input.value=value;input.dispatchEvent(new w.Event('input'));
}
async function choose(slot,label='Tubestock') {
  click('[data-photo-slot="'+slot+'"]');
  const node=q('[data-plant-photo] input[type="file"]:not([capture])');
  const file=new w.File(['original bytes'],'photo.jpg',{type:'image/jpeg'});
  Object.defineProperty(node,'files',{value:[file]});
  node.dispatchEvent(new w.Event('change'));await settle();
  assert.match(q('[data-plant-photo]').textContent,/Preview only/);
  assert(q('[data-plant-photo]').textContent.includes('This change applies to '+label+' only.'));
}
(async()=>{
  try {
    await settle();
    w.GSProductPhotos.resizeImage=async()=>({blob:new w.Blob(['small jpeg'],{type:'image/jpeg'})});
    click('[data-view="stock"]');filter('plants');
    assert.equal(d.querySelectorAll('.item-row').length,680);assert.equal(calls.length,0);
    assert.equal(galleryReads,1,'Both pot sizes and the filtered view share one public photo request');
    filter('plantNeedsPhoto');filter('plantNeedsPhoto');await settle();
    assert.deepEqual(calls.map(c=>c.args.p_item_ids.length),[200,200,200,80]);
    assert.match(q('#reloadPhotos').textContent,/Retry/);assert.equal(q('.empty'),null);
    breakBatch=false;click('#reloadPhotos');await settle();
    assert.equal(rows().length,679);assert.equal(count(),679);
    assert(rows().includes(grassTube),'Tubestock without a count needs its own cover');
    assert(!rows().includes(grass),'Only the 14 cm pot has a photo');
    assert.equal(q('[data-add], [data-sub], #startCount, #onlinePlantOrders'),null);
    search('5120');assert.deepEqual(rows(),[target]);search('5121');assert.deepEqual(rows(),[pot]);
    search(targetName);assert.deepEqual(new Set(rows()),new Set([target,pot]));
    search('coast wattle');assert.deepEqual(new Set(rows()),new Set([target,pot,other,otherPot]),'Shared common names must not merge taxa or sizes');
    assert.equal(calls.length,8);
    await open(target);const editor=q('[data-plant-photo]');
    assert.match(editor.textContent,/Tubestock/);assert.equal(q('[data-product-photo]'),null);
    assert.equal(q('input[capture]').getAttribute('capture'),'environment');
    assert.equal(q('[data-photo-slot="2"]').disabled,true);
    await choose(1);assert.equal(uploads.length,0);assert.equal(operations.size,0);
    click(action('cancel'));assert.equal(uploads.length,0);
    for(const slot of [1,2,3]){
      await choose(slot);assert.equal(uploads.length,slot-1);
      click(action('publish'));await settle();
      if(slot===1){
        assert.match(q(action('publish')).textContent,/Retry same photo/);
        assert.equal(events.length,0);assert.equal(count(),679);
        click(action('publish'));await settle();
      }
      assert.equal(editor,q('[data-plant-photo]'));assert.equal(count(),678);
      assert.match(editor.textContent,/Photo published to Plants of Place/);
      assert.deepEqual(events.at(-1),{itemId:target,species:targetName,plantSize:'tubestock',slot,imageUrl:galleries.get(target)[slot-1]});
      assert.equal(q('[aria-expanded="true"] [data-plant-photo-count]').textContent,slot+' of 3 photos');
      assert.equal(uploads.length,slot);assert.equal(operations.size,slot);
    }
    click('.photo-queue-editor [data-open]');assert.deepEqual(new Set(rows()),new Set([pot,other,otherPot]));
    filter('plantPhotos');assert.deepEqual(new Set(rows()),new Set([target,pot,other,otherPot]));
    await open(target);const before=galleries.get(target).slice();
    await choose(2);assert.match(q(action('publish')).textContent,/Replace photo/);
    click(action('publish'));await settle();
    const after=galleries.get(target);
    assert.equal(after[0],before[0]);assert.notEqual(after[1],before[1]);assert.equal(after[2],before[2]);
    assert.equal(calls.filter(c=>c.name==='store_prepare_plant_size_photo').at(-1).args.p_expected_image_url,before[1]);
    assert(!galleries.has(pot));assert(!galleries.has(other));assert.equal(uploads.length,4);
    for(const upload of uploads){
      assert.equal(upload.targetBucket,bucket);assert.equal(upload.opts.upsert,false);assert.equal(upload.blob.type,'image/jpeg');
      assert(upload.file.startsWith(ids.get(target)+'/'));assert.equal(upload.opts.contentType,'image/jpeg');
    }
    conflict=true;await choose(3);click(action('publish'));await settle();
    assert(q(action('reload')));assert.equal(uploads.length,4);conflict=false;
    click(action('reload'));await settle();assert.equal(q('[data-plant-photo] img').src,after[2]);
    click('[data-view="sale"]');click('[data-view="stock"]');await settle();
    assert.equal(q('[data-plant-photo]'),null);search('Kangaroo Grass');assert.deepEqual(new Set(rows()),new Set([grass,grassTube]));
    filter('plantNeedsPhoto');assert.deepEqual(rows(),[grassTube]);search('');assert.equal(rows().length,678);
    hidden=true;click('#reloadPhotos');await settle();
    assert.equal(rows().length,677,'A temporarily hidden size cannot break the rest of the queue');
    filter('plantPhotos');assert.equal(rows().length,679);assert(!rows().includes(other));assert(rows().includes(otherPot));
    filter('plants');assert.equal(d.querySelectorAll('.item-row').length,680);assert.deepEqual(variants,original);
    search(targetName);
    const db=await w.claude.use('db');
    assert.equal((await db.getPlantPhoto(randomUUID())).eligible,false);
    const change={blob:{type:'image/jpeg',size:50},slot:1,speciesId:ids.get(target),species:targetName,plantSize:'tubestock',expectedImageUrl:after[0]};
    const invalid=e=>e.code==='invalid_argument', unavailable=e=>e.code==='unavailable';
    const callCount=calls.length;
    for(const bad of [{slot:0},{slot:4},{speciesId:undefined},{plantSize:'unknown'},{species:undefined},{blob:{type:'image/png',size:10}}]){
      await assert.rejects(()=>db.publishPlantPhoto(target,{...change,...bad,operationId:randomUUID()}),invalid);
    }
    await assert.rejects(()=>db.getPlantPhotos(['  ']),invalid);assert.equal(calls.length,callCount);
    for(wrongIntent of [{species:otherName},{plant_size:'14cm'},{item_id:pot},{species_id:randomUUID()},{bucket:'store-product-photos'},{path:'escape.jpg'},
      {slot:undefined},{slot:2},{expected_image_url:null},{image_url:'https://example.invalid/other.jpg'}]){
      await assert.rejects(()=>db.publishPlantPhoto(target,{...change,operationId:randomUUID()}),unavailable);
    }
    assert.equal(uploads.length,4);assert.equal(events.length,4);
    // Start with two empty size galleries and work through ordinary stock
    // entries, without opening the photography lists or changing inventory.
    wrongIntent=undefined;
    galleries.delete(target);
    const openVariant=async id=>{
      click('.item-row [data-open="'+id+'"]');await settle();
      assert(q('.item-edit [data-plant-photo]'));
      assert.equal(q('[data-product-photo]'),null);
      assert.deepEqual(calls.at(-1).args.p_item_ids,[id]);
    };
    await openVariant(target);
    assert.equal(q(action('library')).textContent,'Add image');
    assert.equal(q(action('camera')).textContent,'Take photo');
    const stockField=q('.item-edit [data-f="price"]');
    stockField.value='17.50';
    await choose(1);
    assert.equal(uploads.length,4,'Picking a photo only previews it');
    click(action('publish'));await settle();
    assert.equal(stockField.value,'17.50','Photo publication preserves unsaved price fields');
    assert.equal(uploads.length,5);
    const cover=galleries.get(target)[0];
    assert.equal(q('.item-edit [data-plant-photo] img').src,cover);
    await choose(2);
    filter('all');await openVariant(pot);
    assert.equal(q('.item-edit [data-plant-photo] img'),null,'No other size can inherit the published photo or draft');
    assert.equal(q('[data-photo-slot="2"]').disabled,true);
    for(const slot of [1,2,3]){
      await choose(slot,'14 cm pot');click(action('publish'));await settle();
      assert.deepEqual(galleries.get(target),[cover,null,null]);
      assert.ok(galleries.get(pot)[slot-1].startsWith(publicUrl(ids.get(pot)+'/')));
    }
    assert.notEqual(ids.get(pot),ids.get(target));
    click('.item-row [data-open="'+target+'"]');await settle();
    assert.match(q('[data-plant-photo]').textContent,/Preview only/,'Switching sizes retains the correct draft');
    click(action('publish'));await settle();
    assert.equal(galleries.get(target)[0],cover);assert.ok(galleries.get(target)[1]);
    assert.equal(uploads.at(-1).targetBucket,bucket);
    assert.deepEqual(variants,original);
    assert(calls.every(c=>['store_get_plant_size_photos','store_prepare_plant_size_photo','store_publish_plant_photo'].includes(c.name)));
    console.log('PASS Plants of Place: 680 stock items, separate pot sizes, Themeda filter, aliases, zero and absent stock, incomplete batches, draft isolation, immutable uploads, retries, three views, replacement and conflict.');
  } finally {dom.window.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
