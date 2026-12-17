// Real Stock screen and image editor. Resolve gallery reads explicitly so that
// late responses, offline recovery and edits during loading are deterministic.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM, VirtualConsole} = require('jsdom');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const html = read('index.html').replace(/<script src="([^"]+)"><\/script>/g, (_,src) =>
  src.split('?')[0] === 'product-photos.js' ? '<script>'+read('product-photos.js')+'</script>' : '');
const origin = 'https://stock-preview.supabase.co';
const species = 'Acacia longifolia var. sophorae', other = 'Acacia sophorae';
const tubeKey = JSON.stringify([species,'tubestock']), potKey = JSON.stringify([species,'14cm']), otherKey = JSON.stringify([other,'14cm']);
const uuid = '22222222-0000-4000-8000-000000000001';
const image = (bucket,n) => origin+'/storage/v1/object/public/'+bucket+'/'+uuid+'/33333333-0000-4000-8000-00000000000'+n+'.jpg';
const plant = n => image('plant-species-photos',n);
const tool = image('store-product-photos',1);
const shop = () => new Map([['book',['assets/garden.jpg']], ['tool',[tool]], ['blank',[]]]);
const item = (id,name,count=1,extra={}) => ({id,name,price:22,sku:id,stock:{hawthorn:count},...extra});
const catalogue = [
  item('book','Garden book'), item('tool','Hand tool'), item('blank','Birdbath'), item('hidden','Unpublished'),
  item('tube',species+' · Tubestock',8,{scientificName:species,plantSize:'tubestock'}),
  item('pot',species+' · 14 cm',0,{scientificName:species,plantSize:'14cm'}),
  item('other',other,null,{scientificName:other,plantSize:'14cm'}),
];

async function fixture(fetch){
  const items=structuredClone(catalogue), calls={plant:[],shop:[]}, errors=[], saved=[];
  const metadata=itemId=>{
    const item=items.find(i=>i.id===itemId),urls=itemId==='tube'?saved:[];
    return {itemId,species:item.scientificName,plantSize:item.plantSize,speciesId:uuid,imageUrl:urls[0]||null,
      imageUrls:[0,1,2].map(i=>urls[i]||null),eligible:true,published:true};
  };
  const db={
    reconcileStockChanges:async()=>{},pendingCheckouts:async()=>[],
    collection(table){
      const chain={orderBy:()=>chain,limit:()=>chain,onSnapshot:fn=>fn({docs:(table==='items'?items:[]).map(row=>({id:row.id,data:()=>row}))})};
      return chain;
    },
    getStockPhotoIndex(kind){return new Promise((resolve,reject)=>calls[kind].push({resolve,reject}))},
    getPlantPhotos:async ids=>ids.map(metadata),
    getPlantPhoto:async id=>metadata(id),
    async publishPlantPhoto(id,{slot,expectedImageUrl,plantSize}){
      assert.equal(id,'tube');assert.equal(plantSize,'tubestock');assert.equal(expectedImageUrl,saved[slot-1]||null);
      saved[slot-1]=plant(slot);
      return {...metadata(id),slot,imageUrl:plant(slot)};
    },
  };
  const virtualConsole=new VirtualConsole();
  virtualConsole.on('jsdomError',e=>errors.push(e));
  const dom=new JSDOM(html,{url:'https://counter.example.test/',runScripts:'dangerously',pretendToBeVisual:true,virtualConsole,
    beforeParse(w){
      if(fetch)w.fetch=fetch;
      w.GS_CONFIG={SUPABASE_URL:origin,STUDIOS:[{id:'hawthorn',name:'Auburn'}]};
      w.GS_PLANT_SPECIES={plants:[species,other].map(scientificName=>({scientificName,commonNames:['Coast Wattle']}))};
      const user={id:async()=>'staff',me:async()=>({email:'test@example.invalid'}),can:async()=>true};
      w.claude={use:async key=>key==='db'?db:key==='user'?user:null};
      w.URL.createObjectURL=()=>'blob:local';w.URL.revokeObjectURL=()=>{};
    }});
  const w=dom.window,q=selector=>w.document.querySelector(selector);
  const settle=async()=>{await new Promise(resolve=>setImmediate(resolve));if(errors.length)throw errors[0]};
  const click=selector=>{const node=q(selector);assert(node,selector);assert(!node.disabled);node.click()};
  const thumb=id=>q('[data-open="'+id+'"] [data-thumb]');
  const count=()=>[calls.plant.length,calls.shop.length];
  function search(text){const input=q('#itemFind');input.focus();input.value=text;input.dispatchEvent(new w.Event('input'))}
  async function publish(slot){
    click('[data-photo-slot="'+slot+'"]');
    const input=q('[data-plant-photo] input[type=file]:not([capture])');
    Object.defineProperty(input,'files',{value:[new w.File(['test'],'photo.jpg',{type:'image/jpeg'})]});
    input.dispatchEvent(new w.Event('change'));await settle();click('[data-photo-action="publish"]');await settle();
  }
  await settle();assert.deepEqual(count(),[0,0]);
  w.GSProductPhotos.resizeImage=async()=>({blob:new w.Blob(['jpeg'],{type:'image/jpeg'})});
  click('[data-view=stock]');assert.deepEqual(count(),[1,1]);
  return {w,q,calls,click,search,settle,thumb,count,publish,close(){dom.window.close();assert.deepEqual(items,catalogue)}};
}

(async()=>{
  {
    const requests=[];
    const ref={photo_id:42,attribution:'Photographer',license:'cc-by',note:'Representative of this group.',
      url:'https://inaturalist-open-data.s3.amazonaws.com/photos/42/medium.JPG'};
    const b=await fixture((url,opts)=>new Promise(resolve=>requests.push({url,opts,resolve})));
    try{
      b.calls.plant[0].resolve(new Map([[tubeKey,[plant(1)]],[otherKey,[plant(3)]]]));
      b.calls.shop[0].resolve(shop());await b.settle();
      assert.equal(b.thumb('tube').dataset.state,'pending');
      assert.equal(b.thumb('tool').querySelector('img').src,tool);
      assert.equal(requests.length,1);
      const {url,opts,resolve}=requests[0];
      assert.equal(url,'https://plantsofplace.com/data/plant-images.json');
      assert.equal(opts.credentials,'omit');assert.equal(opts.referrerPolicy,'no-referrer');assert.equal(opts.redirect,'error');
      resolve({ok:true,json:async()=>({photos:{[species]:ref,[other]:{...ref,url:'https://bad.example/photos/42/medium.jpg'}}})});
      await b.settle();
      const small=ref.url.replace('medium.','small.');
      for(const id of ['tube','pot']){
        assert.equal(b.thumb(id).querySelector('img').src,small);
        assert.match(b.thumb(id).title,/Photographer · CC BY · Representative of this group\./);
      }
      assert.equal(b.thumb('other').querySelector('img').src,plant(3));
      const image=b.thumb('tube').querySelector('img');
      image.dispatchEvent(new b.w.Event('error'));assert.equal(image.src,ref.url);
      image.dispatchEvent(new b.w.Event('error'));assert.equal(b.thumb('tube').querySelector('img').src,plant(1));
      b.click('[data-open=tube] [data-thumb]');await b.settle();
      assert.equal(b.q('[data-plant-photo] img').src,ref.url);
      assert.equal(b.q('[data-plant-photo] figcaption a').href,'https://www.inaturalist.org/photos/42');
      assert.match(b.q('[data-plant-photo] figcaption').textContent,/Representative of this group\./);
      assert.equal(b.q('[data-plant-photo] figcaption a:last-child').href,'https://creativecommons.org/licenses/by/4.0/');
      await b.publish(1);await b.publish(2);
      assert.equal(b.thumb('tube').querySelector('img').src,small);
      assert.equal(b.thumb('tube').dataset.count,'2');
      assert.equal(b.thumb('pot').dataset.count,undefined);
      assert.equal(requests.length,1);
    }finally{b.close()}
  }
  {
    const id='d9a2f5e6-ef50-42d2-b705-02cf98612c2a';
    const url='https://plantsofplace.com/media/botanical/'+id+'.jpg';
    const ref={ala_id:id,url,attribution:'A. Lyne, Australian Plant Image Index',license:'cc-by-3.0-au',
      note:'Herbarium specimen <b>on file</b>'};
    const cases=[
      ['cc-by-3.0-au','licenses/by/3.0/au/',{url:'https://images.ala.org.au/store/a/2/c/2/'+id+'/original'}],
      ['cc-by-3.0','licenses/by/3.0/',{url:'https://images.ala.org.au/image/proxyImageThumbnailLarge?imageId='+id}],
      ['cc-by','licenses/by/4.0/',{url:url.replace('.jpg','.png')}],
      ['cc0','publicdomain/zero/1.0/',{license:'cc-by-sa'}],
    ];
    for(const [license,path,invalid] of cases){
      const photos={[species]:{...ref,license},[other]:{...ref,...invalid}};
      const b=await fixture(async()=>({ok:true,json:async()=>({photos})}));
      try{
        b.calls.plant[0].resolve(new Map([[tubeKey,[plant(1)]],[otherKey,[plant(2)]]]));await b.settle();
        for(const id of ['tube','pot']){
          assert.equal(b.thumb(id).querySelector('img').src,url);
          assert(b.thumb(id).title.includes(ref.note));
        }
        assert.equal(b.thumb('other').querySelector('img').src,plant(2));
        b.thumb('tube').querySelector('img').dispatchEvent(new b.w.Event('error'));
        assert.equal(b.thumb('tube').querySelector('img').src,plant(1));
        b.click('[data-open=tube] [data-thumb]');await b.settle();
        assert.equal(b.q('[data-plant-photo] img').src,url);
        const caption=b.q('[data-plant-photo] figcaption');
        assert(caption.textContent.includes(ref.note));assert.equal(caption.querySelector('b'),null);
        const [source,licence]=caption.querySelectorAll('a');
        assert.equal(source.textContent,'Atlas of Living Australia');
        assert.equal(source.href,'https://images.ala.org.au/image/'+id);
        assert.equal(licence.href,'https://creativecommons.org/'+path);
      }finally{b.close()}
    }
    for(const changes of [
      {url:url.replace('https:','http:')},{url:url.replace('.com','.com.example')},
      {url:url+'?redirect=1'},{url:url.replace(id,uuid)},{url:url.replace('/botanical/','/other/')},
      {ala_id:id.toUpperCase(),url:url.replace(id,id.toUpperCase())},
      {ala_id:'malformed',url:url.replace(id,'malformed')},{license:'cc-by-nc'},
    ]){
      const photos={[species]:{...ref,...changes}};
      const b=await fixture(async()=>({ok:true,json:async()=>({photos})}));
      try{
        b.calls.plant[0].resolve(new Map());await b.settle();
        assert.equal(b.thumb('pot').dataset.state,'empty',JSON.stringify(changes));
      }finally{b.close()}
    }
  }
  {
    const b=await fixture(async()=>{throw Error('offline')});
    try{
      b.calls.plant[0].resolve(new Map([[potKey,[plant(2)]]]));await b.settle();
      assert.equal(b.thumb('pot').querySelector('img').src,plant(2));
      assert.equal(b.thumb('tube').dataset.state,'empty');
    }finally{b.close()}
  }
  {
    const b=await fixture();
    try{
      assert.equal(b.thumb('book').dataset.state,'pending');
      b.search('co');b.search('Coast Wattle');const input=b.q('#itemFind');input.setSelectionRange(2,2);
      b.calls.shop[0].resolve(shop());b.calls.plant[0].resolve(new Map([[tubeKey,[plant(1),plant(2)]],[potKey,[plant(3)]]]));await b.settle();
      assert.equal(b.w.document.activeElement,input);assert.equal(input.selectionStart,2);
      for(const [id,n] of [['tube',1],['pot',3]]){
        const node=b.thumb(id),img=node.querySelector('img');
        assert.equal(img.src,plant(n));assert.equal(img.loading,'lazy');assert.equal(img.referrerPolicy,'no-referrer');
        assert.equal(node.dataset.count,id==='tube'?'2':undefined);assert.equal(node.getAttribute('aria-label'),id==='tube'?'2 photos':'1 photo');
      }
      assert.equal(b.thumb('other').title,'No studio photo','Shared common names must not merge species');
      b.search('');b.click('[data-stock-filter=plants]');b.click('[data-stock-filter=all]');
      assert.equal(b.thumb('book').querySelector('img').src,'https://shop.gardenerandson.com/assets/garden.jpg');
      assert.equal(b.thumb('tool').querySelector('img').src,tool);
      assert.equal(b.thumb('blank').title,'No photo');assert.equal(b.thumb('hidden').title,'Not listed online');
      b.thumb('tool').querySelector('img').dispatchEvent(new b.w.Event('error'));
      assert.equal(b.thumb('tool').dataset.state,'broken');assert(!b.thumb('tool').querySelector('svg'));
      assert.deepEqual(b.count(),[1,1]);
    }finally{b.close()}
  }
  {
    const b=await fixture();
    try{
      b.click('[data-open=tube] [data-thumb]');await b.settle();
      const field=b.q('[data-f=price]');field.value='29.50';
      assert.equal(b.thumb('pot').dataset.state,'pending');
      await b.publish(1);
      assert.equal(b.thumb('tube').querySelector('img').src,plant(1));assert.equal(b.thumb('pot').querySelector('img'),null);
      b.calls.plant[0].resolve(new Map([[tubeKey,[plant(3)]]]));b.calls.shop[0].resolve(shop());await b.settle();
      assert.equal(b.thumb('tube').querySelector('img').src,plant(1),'Late index cannot replace a newly published cover');
      await b.publish(2);
      assert.equal(b.thumb('tube').querySelector('img').src,plant(1));assert.equal(b.thumb('tube').dataset.count,'2');
      assert.equal(b.thumb('pot').dataset.state,'empty','No fallback to a different pot size');
      assert.equal(b.q('[data-f=price]'),field);assert.equal(field.value,'29.50');
      b.click('[data-stock-filter=plants]');b.click('[data-stock-filter=plantPhotos]');await b.settle();
      assert.equal(b.thumb('tube').dataset.count,'2');assert.equal(b.thumb('pot').dataset.state,'empty');assert.deepEqual(b.count(),[1,1]);
    }finally{b.close()}
  }
  {
    const b=await fixture();
    try{
      const add=b.q('#nName');add.value='Unfinished new item';
      b.calls.shop[0].reject(Error('offline'));await b.settle();
      assert.equal(b.thumb('blank').title,'Photo unavailable');assert.equal(b.q('#refreshThumbs').textContent,'Retry photos');
      b.click('#refreshThumbs');assert.deepEqual(b.count(),[2,2]);
      b.calls.shop[1].resolve(shop());b.calls.plant[1].resolve(new Map([[tubeKey,[plant(2)]]]));await b.settle();
      b.calls.plant[0].resolve(new Map([[tubeKey,[plant(1)]]]));await b.settle();
      assert.equal(b.thumb('tube').querySelector('img').src,plant(2));
      assert.equal(b.q('#refreshThumbs').textContent,'Refresh photos');assert.equal(b.thumb('blank').dataset.state,'empty');
      assert.equal(b.q('#nName'),add);assert.equal(add.value,'Unfinished new item');
    }finally{b.close()}
  }
  {
    const b=await fixture();
    try{
      b.calls.shop[0].resolve(new Map([['book',[tool.replace(origin,'https://bad.example')]],['tool',[plant(1)]],
        ['blank',['assets/image.jpg?redirect=elsewhere']],['hidden',['javascript:alert(1)']]]));
      b.calls.plant[0].resolve(new Map([[tubeKey,['assets/image.jpg']],[potKey,[tool]],[otherKey,[tool]]]));await b.settle();
      assert.equal(b.q('[data-thumb] img'),null);
      for(const row of catalogue)assert.equal(b.thumb(row.id).dataset.state,'error');
    }finally{b.close()}
  }
  console.log('PASS Stock thumbnails: lazy approved covers, distinct missing and failed states, size-specific covers, photo counts, preserved inputs and stale reads.');
})().catch(e=>{console.error(e);process.exitCode=1});
