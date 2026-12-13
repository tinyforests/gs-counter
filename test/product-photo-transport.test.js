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
    path:`${itemId}/${operationId}.jpg`,content_type:blob.type,size_bytes:blob.size,
    expected_image_url:null,image_url:`${origin}/storage/v1/object/public/store-product-photos/${itemId}/${operationId}.jpg`,
    current_image_url:published?(options.newerPhoto || `${origin}/storage/v1/object/public/store-product-photos/${itemId}/${operationId}.jpg`):null,
    uploaded,status:published?'published':'prepared',product_published:true});
  const client={
    from(){const q={select(){return q},eq(){return q},maybeSingle:async()=>({data:{name:'Test steward',role:'steward'}})};return q;},
    auth:{getSession:async()=>({data:{session:{user:{id:'steward',email:'steward@example.test'}}}}),onAuthStateChange(){}},
    async rpc(name,args){
      calls.push({name,args:structuredClone(args)});
      if(name==='store_get_product_photos')return {data:[{item_id:itemId,image_url:null,published:true,eligible:true}],error:null};
      if(options.denied)return {error:{message:'Permission denied'},status:403};
      if(options.ineligible)return {error:{code:'22023',message:'This item has not been added to the store'},status:400};
      if(name==='store_prepare_product_photo'){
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
  console.log('PASS photo transport: immutable upload, lost upload/publication recovery, same-operation replay, conflict, permission denial and response validation.');
})().catch(e=>{console.error(e);process.exitCode=1;});
