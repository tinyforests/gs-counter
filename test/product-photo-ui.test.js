const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {JSDOM}=require('jsdom');
const root=path.join(__dirname,'..'),source=fs.readFileSync(path.join(root,'product-photos.js'),'utf8');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function until(check){for(let i=0;i<150;i++){if(check())return;await tick()}throw Error('Photo UI did not reach expected state')}
const item={id:'00000000-0000-4000-8000-000000000001',name:'Example book'};
const current={itemId:item.id,eligible:true,published:true,imageUrl:'assets/current.jpg'};
const uploaded='https://example.supabase.co/storage/v1/object/public/store-product-photos/example.jpg';
function browser(){
  const dom=new JSDOM('<main><div id="photo"></div><input id="unsaved" value="Keep this edit"></main>',{url:'https://counter.example.test/',runScripts:'outside-only',pretendToBeVisual:true});
  const w=dom.window,d=w.document,env={created:[],revoked:[],encodes:[],draws:[],fills:[],bytes:400000,width:4032,height:3024,failDecode:false};
  w.URL.createObjectURL=blob=>{const url='blob:local-photo-'+env.created.length;env.created.push({url,blob});return url};
  w.URL.revokeObjectURL=url=>env.revoked.push(url);
  w.Image=class{constructor(){this.naturalWidth=env.width;this.naturalHeight=env.height}set src(value){this.source=value;queueMicrotask(()=>env.failDecode?this.onerror?.():this.onload?.())}};
  w.HTMLCanvasElement.prototype.getContext=function(){return {fillStyle:'',fillRect:(...args)=>env.fills.push(args),drawImage:(...args)=>env.draws.push(args)}};
  w.HTMLCanvasElement.prototype.toBlob=function(callback,type,quality){env.encodes.push({width:this.width,height:this.height,type,quality});callback(new w.Blob([new Uint8Array(typeof env.bytes==='function'?env.bytes(quality,this.width):env.bytes)],{type}))};
  w.eval(source);
  const b={dom,w,d,env,api:w.GSProductPhotos,host:d.getElementById('photo')};
  b.action=name=>b.host.querySelector(`[data-photo-action="${name}"]`);
  b.slot=number=>b.host.querySelector(`[data-photo-slot="${number}"]`);
  b.choose=async()=>{const input=b.host.querySelector('input[type="file"]:not([capture])');assert.ok(input);Object.defineProperty(input,'files',{configurable:true,value:[new w.File(['original EXIF GPS bytes'],'photo.jpg',{type:'image/jpeg'})]});input.dispatchEvent(new w.Event('change'));await until(()=>b.action('publish')&&!b.action('publish').disabled)};
  b.remount=db=>{const next=d.createElement('section');b.host.replaceWith(next);b.host=next;b.api.mount(next,{item,canWrite:true,db})};
  b.open=async db=>{b.api.mount(b.host,{item,canWrite:true,db});await until(()=>b.action('library'))};
  return b;
}
(async()=>{let checks=0;
  {
    const b=browser(),original=new b.w.File(['original metadata'],'phone.heic',{type:'image/heic'});
    const result=await b.api.resizeImage(original);
    assert.equal(result.width,1600);assert.equal(result.height,1200);assert.equal(result.blob.type,'image/jpeg');assert.ok(result.blob.size<=1000000);assert.notEqual(result.blob,original);
    assert.ok(b.env.encodes.every(e=>e.type==='image/jpeg'));assert.deepEqual(b.env.fills[0],[0,0,1600,1200]);assert.equal(b.env.draws.length,1);assert.deepEqual(b.env.revoked,[b.env.created[0].url]);b.dom.window.close();checks++;
  }
  {
    const b=browser();b.env.bytes=(quality,width)=>width<=1280?600000:1200000;
    const result=await b.api.resizeImage(new b.w.File(['pixels'],'photo.png',{type:'image/png'}));assert.equal(result.width,1280);assert.ok(result.blob.size<=1000000);assert.equal(b.env.encodes.length,5);b.dom.window.close();checks++;
  }
  {
    const b=browser();b.env.width=640;b.env.height=480;
    const result=await b.api.resizeImage(new b.w.File(['pixels'],'photo.webp',{type:'image/webp'}));assert.equal(result.width,640);assert.equal(result.height,480,'Do not enlarge small photos');
    await assert.rejects(()=>b.api.resizeImage({size:31*1024*1024,type:'image/jpeg'}),/30 MB/);await assert.rejects(()=>b.api.resizeImage({size:10,type:'image/svg+xml'}),/JPEG/);
    b.env.failDecode=true;await assert.rejects(()=>b.api.resizeImage(new b.w.File(['bad'],'photo.heic',{type:'image/heic'})),/could not open/);assert.equal(b.env.revoked.length,2);b.dom.window.close();checks++;
  }
  {
    const b=browser();let reads=0,publishes=0;const db={getStoreProductPhoto:async()=>{reads++;return {...current,eligible:false,published:false}},publishStoreProductPhoto:async()=>{publishes++}};
    for(const options of [{canWrite:false,item},{canWrite:true,item:{...item,scientificName:'Example species'}},{canWrite:true,item:{...item,archived:true}}]){b.api.mount(b.host,{...options,db});assert.equal(b.host.hidden,true)}
    assert.equal(reads,0);b.api.mount(b.host,{canWrite:true,item,db});await until(()=>b.host.textContent.includes('has not been changed'));assert.equal(reads,1);assert.equal(b.action('camera'),null);assert.equal(publishes,0);b.dom.window.close();checks++;
  }
  {
    const b=browser(),db={getStoreProductPhoto:async()=>({...current,published:false}),publishStoreProductPhoto:async()=>{throw Error('Must not publish')}};
    b.api.mount(b.host,{item,canWrite:true,db});await until(()=>b.host.textContent.includes('has not been changed'));assert.equal(b.action('publish'),null);assert.equal(b.action('library'),null);b.dom.window.close();checks++;
  }
  {
    const b=browser();let publishes=0;const db={getStoreProductPhoto:async()=>({...current}),publishStoreProductPhoto:async()=>{publishes++}};await b.open(db);
    assert.equal(b.host.querySelector('input[capture]').getAttribute('capture'),'environment');assert.equal(b.host.querySelectorAll('input[type=file]:not([capture])').length,1);assert.equal(b.env.created.length,0,'Mount does not open camera or read files');
    assert.equal(b.host.querySelector('img').src,'https://shop.gardenerandson.com/assets/current.jpg');await b.choose();assert.equal(publishes,0);assert.equal(b.action('publish').textContent,'Replace photo');
    assert.equal(b.host.querySelectorAll('img').length,2);assert.match(b.host.textContent,/makes this photo public/);assert.equal(b.d.activeElement,b.action('publish'));
    b.remount(db);assert.equal(b.action('publish').textContent,'Replace photo','Unsubmitted preview survives remount');
    b.action('cancel').click();assert.equal(publishes,0);assert.equal(b.host.querySelectorAll('img').length,1);assert.equal(b.action('publish'),null);assert.equal(b.d.getElementById('unsaved').value,'Keep this edit');b.dom.window.close();checks++;
  }
  {
    const b=browser(),calls=[];let attempts=0;const db={getStoreProductPhoto:async()=>({...current}),publishStoreProductPhoto:async(id,args,progress)=>{
      calls.push({id,...args});progress('uploading');if(++attempts<3)throw Object.assign(Error('private provider text'),{code:attempts===1?'unavailable':'invalid_argument'});return {...current,imageUrl:uploaded}}};
    await b.open(db);await b.choose();b.action('publish').click();await until(()=>b.action('publish')?.textContent==='Retry same photo');
    assert.equal(b.action('camera').disabled,true);assert.equal(b.action('cancel').disabled,true);assert.equal(b.host.textContent.includes('private provider text'),false);
    b.remount(db);b.action('publish').click();await until(()=>b.host.textContent.includes('Could not confirm'));assert.equal(b.action('cancel').disabled,true,'Later auth denial must not discard earlier uncertain write');
    b.action('publish').click();await until(()=>b.host.textContent.includes('Photo published'));assert.equal(calls.length,3);assert.ok(calls.every(c=>c.operationId===calls[0].operationId&&c.blob===calls[0].blob&&c.expectedImageUrl===current.imageUrl));
    assert.equal(b.host.querySelector('img').src,uploaded);assert.equal(b.d.getElementById('unsaved').value,'Keep this edit');b.dom.window.close();checks++;
  }
  {
    const b=browser();let resolvePublish,reads=0,publishes=0;const db={getStoreProductPhoto:async()=>{reads++;return {...current}},publishStoreProductPhoto:()=>{publishes++;return new Promise(resolve=>{resolvePublish=resolve})}};
    await b.open(db);await b.choose();b.action('publish').click();b.remount(db);assert.equal(b.action('publish').disabled,true);assert.equal(reads,1,'Remount during upload cannot start a metadata reload');
    b.action('publish').click();assert.equal(publishes,1);resolvePublish({...current,imageUrl:uploaded});await until(()=>b.host.textContent.includes('Photo published'));assert.equal(b.host.querySelector('img').src,uploaded);b.dom.window.close();checks++;
  }
  {
    const b=browser(),calls=[];let reads=0;const changed='https://example.supabase.co/storage/v1/object/public/store-product-photos/newer.jpg';
    const db={getStoreProductPhoto:async()=>({...current,imageUrl:++reads===1?current.imageUrl:changed}),publishStoreProductPhoto:async(id,args)=>{calls.push(args);throw Object.assign(Error(),{code:'conflict'})}};
    await b.open(db);await b.choose();b.action('publish').click();await until(()=>b.action('reload'));assert.equal(b.action('publish'),null);assert.equal(calls.length,1);
    b.action('reload').click();await until(()=>b.action('library')&&!b.action('library').disabled);assert.equal(b.host.querySelectorAll('img').length,1);assert.equal(b.host.querySelector('img').src,changed);assert.equal(calls.length,1);
    await b.choose();b.action('publish').click();await until(()=>calls.length===2);assert.notEqual(calls[0].operationId,calls[1].operationId);assert.equal(calls[1].expectedImageUrl,changed);b.dom.window.close();checks++;
  }
  {
    const b=browser();let calls=0;const newer='https://example.supabase.co/storage/v1/object/public/store-product-photos/newer-than-mine.jpg';
    const db={getStoreProductPhoto:async()=>({...current}),publishStoreProductPhoto:async()=>{calls++;return {...current,imageUrl:newer,superseded:true}}};await b.open(db);await b.choose();b.action('publish').click();
    await until(()=>b.host.textContent.includes('another steward has since replaced it'));assert.equal(b.host.querySelector('img').src,newer);assert.equal(b.action('publish'),null);assert.equal(calls,1);b.dom.window.close();checks++;
  }
  {
    const b=browser();let calls=0;const db={getStoreProductPhoto:async()=>({...current}),publishStoreProductPhoto:async()=>{calls++;return {...current,published:false,imageUrl:uploaded}}};
    await b.open(db);await b.choose();b.action('publish').click();await until(()=>b.host.textContent.includes('no longer published'));
    assert.equal(b.action('publish'),null);assert.equal(b.action('library'),null);assert.equal(calls,1,'Completed replay must not loop after later unpublishing');b.dom.window.close();checks++;
  }
  {
    const calls=[],rows=[item,{id:'plant',name:'Plant',scientificName:'Example species'}].map((row,i)=>({...row,price:5,sku:String(i+1),stock:{hawthorn:1}}));
    const db={reconcileStockChanges:async()=>{},pendingCheckouts:async()=>[],getStoreProductPhoto:async id=>{calls.push(id);return {...current}},publishStoreProductPhoto:async()=>({...current,imageUrl:uploaded}),
      collection(table){const q={orderBy(){return q},limit(){return q},onSnapshot(fn){fn({docs:(table==='items'?rows:[]).map(row=>({id:row.id,data:()=>row}))})}};return q}};
    let html=fs.readFileSync(path.join(root,'index.html'),'utf8').replace(/<script src="[^"]+"><\/script>/g,'');html=html.replace('<script>','<script>'+source+'</script><script>');
    const dom=new JSDOM(html,{url:'https://counter.example.test/',runScripts:'dangerously',pretendToBeVisual:true,beforeParse(w){w.GS_CONFIG={STUDIOS:[{id:'hawthorn',name:'Auburn'}]};w.claude={use:async name=>name==='db'?db:name==='user'?{id:async()=> 'steward',me:async()=>({email:'steward@example.test'}),can:async()=>true}:null}}});
    const d=dom.window.document;await until(()=>d.getElementById('name'));d.querySelector('[data-view="stock"]').click();await until(()=>d.querySelector(`[data-open="${item.id}"]`));d.querySelector(`[data-open="${item.id}"]`).click();await until(()=>d.querySelector('[data-photo-action="camera"]'));
    const nameField=d.querySelector('[data-f="name"]');nameField.value='Unsaved item edit';assert.equal(d.querySelector('[data-product-photo]').closest('.item-edit').dataset.edit,item.id);assert.equal(nameField.value,'Unsaved item edit');assert.deepEqual(calls,[item.id]);
    d.querySelector('[data-open="plant"]').click();assert.equal(d.querySelector('[data-product-photo]'),null);assert.deepEqual(calls,[item.id]);dom.window.close();checks++;
  }
  // Fill all three positions in one edit, then replace only the middle shot.
  {
    const b=browser(),urls=[null,null,null],writes=[],events=[];
    b.w.addEventListener('gs-product-photo-published',e=>events.push({...e.detail}));
    const db={
      getStoreProductPhoto:async()=>({...current,imageUrl:urls[0],imageUrls:urls.slice()}),
      publishStoreProductPhoto:async(id,args)=>{
        assert.equal(args.expectedImageUrl,urls[args.slot-1]);writes.push({...args});
        const photo='assets/shot-'+writes.length+'.jpg';urls[args.slot-1]=photo;
        return {...current,slot:args.slot,imageUrl:photo};
      }
    };
    await b.open(db);assert.equal(b.slot(2).disabled,true);assert.equal(b.slot(3).disabled,true);
    for(const slot of [1,2,3,2]){
      assert.equal(b.slot(slot).disabled,false);b.slot(slot).click();
      assert.equal(b.slot(slot).getAttribute('aria-pressed'),'true');
      if(slot===2&&!urls[1])assert.equal(b.slot(3).disabled,true);
      const old=urls[slot-1],before=writes.length;await b.choose();
      assert.equal(b.action('publish').textContent,old?'Replace photo':'Publish photo');
      assert.equal(writes.length,before);assert.equal(events.length,before);
      assert.equal(b.slot(1).disabled,true,'A preview cannot switch position');
      b.remount(db);assert.equal(b.slot(slot).getAttribute('aria-pressed'),'true');
      b.action('publish').click();await until(()=>events.length===before+1);
      assert.equal(writes[before].slot,slot);
      assert.deepEqual(events[before],{itemId:item.id,slot,imageUrl:urls[slot-1]});
    }
    assert.deepEqual(urls,['assets/shot-1.jpg','assets/shot-4.jpg','assets/shot-3.jpg']);
    assert.equal(new Set(writes.map(w=>w.operationId)).size,4);
    for(const slot of [1,2,3]){b.slot(slot).click();assert.equal(b.host.querySelector('img').src,'https://shop.gardenerandson.com/'+urls[slot-1])}
    assert.equal(b.slot(4),null);b.dom.window.close();checks++;
  }
  // A missing reply and remount keep the operation tied to the second photo.
  // A replay returns the latest shop photo, which may be another steward's.
  {
    const b=browser(),calls=[],events=[],newer='assets/second-newer.jpg';
    b.w.addEventListener('gs-product-photo-published',e=>events.push({...e.detail}));
    const db={getStoreProductPhoto:async()=>({...current,imageUrls:[current.imageUrl,'assets/second.jpg','assets/third.jpg']}),
      publishStoreProductPhoto:async(id,args)=>{
        calls.push({...args});
        if(calls.length===1)throw Object.assign(Error(),{code:'unavailable'});
        return {...current,slot:2,imageUrl:newer,superseded:true};
      }};
    await b.open(db);b.slot(2).click();await b.choose();b.action('publish').click();
    await until(()=>b.action('publish')?.textContent==='Retry same photo');
    assert.equal(b.slot(3).disabled,true);assert.equal(events.length,0);
    b.remount(db);b.slot(3).click();b.action('publish').click();await until(()=>events.length===1);
    assert.equal(calls.length,2);assert.equal(calls[0].slot,2);assert.equal(calls[1].slot,2);
    assert.equal(calls[0].expectedImageUrl,'assets/second.jpg');assert.equal(calls[1].expectedImageUrl,calls[0].expectedImageUrl);
    assert.equal(calls[0].operationId,calls[1].operationId);assert.equal(calls[0].blob,calls[1].blob);
    assert.deepEqual(events[0],{itemId:item.id,slot:2,imageUrl:newer});
    b.slot(1).click();assert.equal(b.host.querySelector('img').src,'https://shop.gardenerandson.com/assets/current.jpg');
    b.slot(3).click();assert.equal(b.host.querySelector('img').src,'https://shop.gardenerandson.com/assets/third.jpg');
    b.dom.window.close();checks++;
  }
  {
    const b=browser(),events=[];let reads=0;
    b.w.addEventListener('gs-product-photo-published',e=>events.push({...e.detail}));
    const db={getStoreProductPhoto:async()=>({...current,imageUrls:[current.imageUrl,'assets/second.jpg',++reads===1?null:'assets/third.jpg']}),
      publishStoreProductPhoto:async()=>{throw Object.assign(Error(),{code:'conflict'})}};
    await b.open(db);b.slot(3).click();await b.choose();b.action('publish').click();
    await until(()=>b.action('reload'));assert.equal(events.length,0);
    b.action('reload').click();await until(()=>b.action('library'));
    assert.equal(b.slot(3).getAttribute('aria-pressed'),'true');
    assert.equal(b.host.querySelector('img').src,'https://shop.gardenerandson.com/assets/third.jpg');
    assert.equal(b.action('publish'),null);b.dom.window.close();checks++;
  }
  console.log(`PASS ${checks} photo UI checks: JPEG bounds/metadata separation, explicit publication, eligibility, draft and retry recovery, real stock editor, three sequential positions, independent replacements and per-slot conflict handling.`);
})().catch(error=>{console.error(error);process.exitCode=1});
