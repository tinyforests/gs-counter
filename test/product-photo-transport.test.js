const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const itemId='11111111-1111-4111-8111-111111111111';
const operationId='22222222-2222-4222-8222-222222222222';
const origin='https://exampleprojectphotos.supabase.co';
async function fixture(options={}){
  const calls=[], uploads=[];
  let uploaded=false, published=false, publicationCount=0, lost=options.lostPublish||0;
  const blob={type:'image/jpeg',size:1234};
  const intent=()=>({operation_id:operationId,item_id:itemId,bucket:'store-product-photos',
    ...(options.slot===undefined?{}:{slot:options.slot}),
    path:`${itemId}/${operationId}.jpg`,content_type:blob.type,size_bytes:blob.size,
    expected_image_url:options.previous||null,image_url:`${origin}/storage/v1/object/public/store-product-photos/${itemId}/${operationId}.jpg`,
    current_image_url:published?(options.newerPhoto || `${origin}/storage/v1/object/public/store-product-photos/${itemId}/${operationId}.jpg`):null,
    uploaded,status:published?'published':'prepared',product_published:true});
  const client={
    from(table){
      if(table==='store_products')return {
        select(columns,opts){
          if(columns==='item_id,category'){
            const filters={};
            return {eq(k,v){filters[k]=v;return this},async maybeSingle(){
              assert.equal(filters.published,true);
              return {data:{item_id:options.wrongCategoryId||filters.item_id,category:options.category||'objects'}};
            }};
          }
          assert.equal(columns,'item_id,image_url,image_url_2,image_url_3');assert.equal(opts.count,'exact');return this
        },
        eq(name,value){assert.equal(name,'published');assert.equal(value,true);return this},
        order(key,opts){assert.equal(key,'item_id');assert.equal(opts.ascending,true);return this},
        range(start,end){assert.equal(end-start,499);return options.covers(start)}
      };
      const q={select(){return q},eq(){return q},maybeSingle:async()=>({data:{name:'Test steward',role:'steward'}})};return q;
    },
    auth:{getSession:async()=>({data:{session:{user:{id:'steward',email:'steward@example.test'}}}}),onAuthStateChange(){}},
    async rpc(name,args){
      calls.push({name,args:structuredClone(args)});
      if(name==='plant_size_gallery')return {data:options.plants};
      if(name==='store_get_product_photos')return {data:options.metadata?options.metadata(args.p_item_ids):[{item_id:itemId,image_url:null,published:true,eligible:true}],error:null};
      if(options.denied)return {error:{message:'Permission denied'},status:403};
      if(options.ineligible)return {error:{code:'22023',message:'This item has not been added to the store'},status:400};
      if(name==='store_prepare_product_photo'||name==='store_prepare_gallery_photo'){
        if(options.conflict)return {error:{message:'Product photo changed; refresh before publishing'},status:409};
        const row=intent();if(options.wrongPath)row.path='another-product/photo.jpg';
        return {data:row,error:null};
      }
      assert.equal(name,'store_publish_product_photo');
      if(options.mismatch)return {error:{code:'22023',message:'The uploaded file does not match this photo operation'},status:400};
      assert.equal(uploaded,true,'Publication requires successful upload');
      if(!published){published=true;publicationCount++;}
      if(lost-->0)throw Error('Network reply lost after publication');
      return {data:intent(),error:null};
    },
    storage:{from(bucket){assert.equal(bucket,'store-product-photos');return {async upload(p,b,opts){
      uploads.push({p,b,opts});assert.equal(opts.upsert,false);assert.equal(opts.contentType,'image/jpeg');
      if(options.rejectUpload)return {error:{message:'Permission denied'},data:null};
      uploaded=true;
      if(options.lostUpload)throw Error('Network reply lost after upload');
      return {data:{path:p},error:null};
    }}}}
  };
  const dom=new JSDOM('<body></body>',{runScripts:'outside-only',url:'https://counter.example.test/'});
  const w=dom.window;w.GS_CONFIG={SUPABASE_URL:origin,SUPABASE_ANON_KEY:'public',REQUIRE_SIGN_IN:true};
  w.supabase={createClient:()=>client};
  w.eval(fs.readFileSync(path.join(__dirname,'../backend.js'),'utf8'));
  const db=await w.claude.use('db');
  return {dom,db,blob,calls,uploads,commits:()=>publicationCount};
}
(async()=>{
  for(const options of [{},{lostUpload:true},{lostPublish:2}]){
    const t=await fixture(options),change={blob:t.blob,operationId,expectedImageUrl:null};
    assert.equal((await t.db.getStoreProductPhoto(itemId)).eligible,true);
    if(options.lostPublish)await assert.rejects(()=>t.db.publishStoreProductPhoto(itemId,change),e=>e.code==='unavailable');
    const result=await t.db.publishStoreProductPhoto(itemId,change);
    assert.equal(result.imageUrl,`${origin}/storage/v1/object/public/store-product-photos/${itemId}/${operationId}.jpg`);
    assert.equal(t.commits(),1);assert.equal(t.uploads.length,1);
    for(const call of t.calls.filter(c=>c.name!=='store_get_product_photos'))assert.equal(call.args.p_operation_id,operationId);
    await t.db.publishStoreProductPhoto(itemId,change);assert.equal(t.commits(),1);assert.equal(t.uploads.length,1);
    t.dom.window.close();
  }
  for(const [options,code] of [[{denied:true},'invalid_argument'],[{ineligible:true},'invalid_argument'],[{conflict:true},'conflict'],[{wrongPath:true},'unavailable'],[{rejectUpload:true},'invalid_argument'],[{mismatch:true},'invalid_argument']]){
    const t=await fixture(options);
    await assert.rejects(()=>t.db.publishStoreProductPhoto(itemId,{blob:t.blob,operationId,expectedImageUrl:null}),e=>e.code===code);
    assert.equal(t.commits(),0);assert.equal(t.calls.some(c=>c.name==='store_publish_product_photo'),!!options.mismatch);
    t.dom.window.close();
  }
  const newerPhoto='https://shop.gardenerandson.com/assets/newer-photo.jpg';
  const superseded=await fixture({lostPublish:2,newerPhoto});
  const earlier={blob:superseded.blob,operationId,expectedImageUrl:null};
  await assert.rejects(()=>superseded.db.publishStoreProductPhoto(itemId,earlier),e=>e.code==='unavailable');
  const current=await superseded.db.publishStoreProductPhoto(itemId,earlier);
  assert.equal(current.imageUrl,newerPhoto);assert.equal(current.superseded,true);assert.equal(superseded.commits(),1);superseded.dom.window.close();
  const t=await fixture();
  await assert.rejects(()=>t.db.publishStoreProductPhoto(itemId,{blob:{type:'image/svg+xml',size:10},operationId,expectedImageUrl:null}),e=>e.code==='invalid_argument');
  assert.equal(t.calls.length,0);assert.equal(t.uploads.length,0);t.dom.window.close();
  for(const slot of [1,2,3]){
    const previous='assets/previous-'+slot+'.jpg';
    const gallery=await fixture({slot,previous,lostUpload:true,lostPublish:2});
    const change={slot,blob:gallery.blob,operationId,expectedImageUrl:previous};
    await assert.rejects(()=>gallery.db.publishStoreProductPhoto(itemId,change),e=>e.code==='unavailable');
    const retried=await gallery.db.publishStoreProductPhoto(itemId,change);
    assert.equal(retried.slot,slot);assert.equal(gallery.commits(),1);assert.equal(gallery.uploads.length,1);
    const prepares=gallery.calls.filter(c=>c.name.startsWith('store_prepare_'));
    assert.equal(prepares.length,3);
    for(const call of prepares){
      assert.equal(call.name,slot===1?'store_prepare_product_photo':'store_prepare_gallery_photo');
      assert.equal(call.args.p_slot,slot===1?undefined:slot);assert.equal(call.args.p_expected_image_url,previous);
      assert.equal(call.args.p_operation_id,operationId);
    }
    gallery.dom.window.close();
  }
  for(const slot of [0,4,'2',null]){
    const f=await fixture();
    await assert.rejects(()=>f.db.publishStoreProductPhoto(itemId,{slot,blob:f.blob,operationId}),e=>e.code==='invalid_argument');
    assert.equal(f.calls.length,0);assert.equal(f.uploads.length,0);f.dom.window.close();
  }
  for(const slot of [undefined,1,3]){
    const f=await fixture({slot});
    await assert.rejects(()=>f.db.publishStoreProductPhoto(itemId,{slot:2,blob:f.blob,operationId}),e=>e.code==='unavailable');
    assert.equal(f.uploads.length,0,'Reject cross-slot or unlabelled gallery responses before upload');f.dom.window.close();
  }
  const ids=Array.from({length:438},(_,i)=>'00000000-0000-4000-8000-'+i.toString(16).padStart(12,'0'));
  const photoRow=id=>({item_id:id,eligible:true,published:true,image_url:null,image_url_2:null,image_url_3:null});
  {
    const b=await fixture({category:'books'});
    assert.equal((await b.db.getStoreProductPhoto(itemId)).category,'books');
    b.dom.window.close();
    const wrong=await fixture({wrongCategoryId:operationId});
    await assert.rejects(()=>wrong.db.getStoreProductPhoto(itemId),/verify this shop category/);
    wrong.dom.window.close();
  }
  {
    const f=await fixture({metadata:batch=>batch.map(id=>id===ids[301]?{...photoRow(id),image_url:'assets/a.jpg',image_url_2:'assets/b.jpg',image_url_3:'assets/c.jpg'}:photoRow(id)).reverse()});
    assert.equal((await f.db.getStoreProductPhotos([])).length,0);assert.equal(f.calls.length,0);
    const photos=await f.db.getStoreProductPhotos([...ids,ids[0]]);
    assert.deepEqual(f.calls.map(c=>c.args.p_item_ids.length),[200,200,38]);
    assert.deepEqual(Array.from(photos,p=>p.itemId),ids);assert.equal(photos[301].imageUrl,'assets/a.jpg');
    assert.deepEqual(Array.from(photos[301].imageUrls),['assets/a.jpg','assets/b.jpg','assets/c.jpg']);
    assert.deepEqual(Array.from(photos[437].imageUrls),[null,null,null]);
    const single=await f.db.getStoreProductPhoto(ids[301]);assert.deepEqual(Array.from(single.imageUrls),Array.from(photos[301].imageUrls));
    await assert.rejects(()=>f.db.getStoreProductPhotos([ids[0],'wrong']),e=>e.code==='invalid_argument');
    assert.equal(f.calls.length,4);assert.equal(f.uploads.length,0);f.dom.window.close();
  }
  for(const metadata of [
    batch=>batch.map(photoRow).slice(1),
    batch=>batch.map(()=>photoRow(batch[0])),
    batch=>batch.map(id=>({...photoRow(id),image_url_2:42})),
    batch=>batch.map(id=>({...photoRow(id),eligible:null})),
    batch=>batch.map(id=>({...photoRow(id),item_id:operationId})),
    batch=>batch.includes(ids[201])?[]:batch.map(photoRow),
  ]){
    const f=await fixture({metadata});
    await assert.rejects(()=>f.db.getStoreProductPhotos(ids),e=>e.code==='unavailable');
    assert.equal(f.uploads.length,0);f.dom.window.close();
  }
  {
    const rows=[{item_id:itemId,image_url:'assets/book.jpg',image_url_2:'assets/back.jpg',image_url_3:null},
      {item_id:operationId,image_url:null,image_url_2:null,image_url_3:null}];
    const offsets=[];
    const f=await fixture({covers:start=>{offsets.push(start);return {data:rows.slice(start,start+1),count:2}},
      plants:[{scientific_name:'Acacia acinacea',plant_size:'14cm',image_urls:['one.jpg','two.jpg']},
        {scientific_name:'Acacia acinacea',plant_size:'tubestock',image_urls:['tube.jpg']}]});
    const shop=await f.db.getStockPhotoIndex('shop');
    assert.deepEqual(offsets,[0,1],'The API can cap a page below the requested size');
    assert.deepEqual([...shop.get(itemId)],['assets/book.jpg','assets/back.jpg']);
    assert.deepEqual([...shop.get(operationId)],[]);
    const plants=await f.db.getStockPhotoIndex('plant');
    assert.deepEqual([...plants.get(JSON.stringify(['Acacia acinacea','14cm']))],['one.jpg','two.jpg']);
    assert.deepEqual([...plants.get(JSON.stringify(['Acacia acinacea','tubestock']))],['tube.jpg']);
    assert.deepEqual(f.calls,[{name:'plant_size_gallery',args:{}}]);
    assert.equal(f.uploads.length,0);
    f.dom.window.close();
    for(const second of [{data:[],count:2},{data:[rows[0]],count:2},{error:{message:'unavailable'}}]){
      const g=await fixture({covers:start=>start?second:{data:[rows[0]],count:2},plants:[{scientific_name:'Acacia',plant_size:'14cm',image_urls:[null,'bad']}]});
      await assert.rejects(()=>g.db.getStockPhotoIndex('shop'));
      await assert.rejects(()=>g.db.getStockPhotoIndex('plant'));
      g.dom.window.close();
    }
    const row={scientific_name:'Acacia',plant_size:'14cm',image_urls:['one.jpg']};
    for(const plants of [[row,row],[{...row,plant_size:undefined}],[{...row,plant_size:'unsupported'}]]){
      const g=await fixture({plants});await assert.rejects(()=>g.db.getStockPhotoIndex('plant'));g.dom.window.close();
    }
  }
  console.log('PASS photo transport: immutable uploads, stable retries, permission and conflict handling, per-slot intent validation, three-position galleries, published stock thumbnails and complete batched metadata.');
})().catch(e=>{console.error(e);process.exitCode=1;});
