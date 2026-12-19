// Real Sale screens and authenticated photo adapter. The network, stock
// subscription and checkout writes are all local in-memory fixtures.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM,VirtualConsole} = require('jsdom');
const read = name => fs.readFileSync(path.join(__dirname,'..',name),'utf8');
const html = read('index.html').replace(/<script src="([^"]+)"><\/script>/g,(_,src)=>
  ['product-photos.js','reports.js'].includes(src.split('?')[0]) ? '<script>'+read(src.split('?')[0])+'</script>' : '');
const origin='https://sale-preview.supabase.co';
const species='Acacia longifolia var. sophorae';
const uid=n=>'11111111-0000-4000-8000-00000000000'+n;
const plant=origin+'/storage/v1/object/public/plant-species-photos/'+uid(5)+'/'+uid(6)+'.jpg';
const tube=origin+'/storage/v1/object/public/plant-species-photos/'+uid(7)+'/'+uid(8)+'.jpg';
const cover='https://shop.gardenerandson.com/assets/book.jpg';
const item=(n,name,price,plantSize)=>({id:uid(n),name,sku:String(5119+n),stock:{hawthorn:5},price,
  ...(plantSize?{scientificName:species,plantSize}:{})});
const items=[{...item(1,'Garden book',22),shopCategory:'books'},item(2,species+' · 14 cm',19.5,'14cm'),item(3,species+' · Tube',12,'tubestock'),
  item(4,'No cover',8),item(5,'Unlisted',15),item(6,'Unsafe cover',10)];
const card=n=>'.item[data-id="'+uid(n)+'"]';

async function fixture({resume=false,offline=false,denyOnce=false}={}){
  const calls={plant:0,shop:0},errors=[],saved={};
  let stock,resolvePhotos;
  const wait=new Promise(resolve=>{resolvePhotos=resolve});
  const client={
    auth:{getSession:async()=>({data:{session:{user:{id:'staff',email:'staff@example.test'}}}}),onAuthStateChange(){}},
    from(table){
      if(table==='stewards')return {select(){return this},eq(){return this},maybeSingle:async()=>({data:{role:'steward'}})};
      assert.equal(table,'store_products');
      return {select(){return this},eq(){return this},order(){return this},async range(){
        calls.shop++;await wait;
        if(offline)throw Error('offline');
        return {data:[[1,'assets/book.jpg'],[4,null],[6,'https://invalid.example/image.jpg']].map(([n,image_url])=>
          ({item_id:uid(n),image_url,image_url_2:null,image_url_3:null}))};
      }};
    },
    async rpc(name){
      assert.equal(name,'plant_size_gallery');
      calls.plant++;await wait;
      if(offline)throw Error('offline');
      return {data:[{scientific_name:species,plant_size:'14cm',image_urls:[plant]},
        {scientific_name:species,plant_size:'tubestock',image_urls:[tube]}]};
    }
  };
  const db={
    reconcileStockChanges:async()=>{},pendingCheckouts:async()=>[],
    collection(table){
      const chain={orderBy:()=>chain,limit:()=>chain,add:async()=>{},onSnapshot(fn){
        if(table!=='items')return fn({docs:[]});
        stock=()=>fn({docs:items.map(i=>({id:i.id,data:()=>structuredClone(i)}))});
        if(!resume)stock();
      }};return chain;
    },
    async getCheckout(id){return {id,status:'prepared',payload:{customerName:'Test',lines:[
      {itemId:uid(2),name:'Older plant label',qty:1,price:19.5},
      {itemId:uid(3),name:'Older tube label',qty:1,price:12,scientificName:species},
      {itemId:uid(1),name:'Older book label',qty:1,price:22},
      {itemId:null,name:'Garden book',qty:1,price:3,manual:true}]}}},
    async prepareCheckout(id,payload){saved.hold=structuredClone(payload);return {status:'prepared'}},
    async startPayment(id,method){return {status:'payment_pending',method}},
    async recordSale(id,payload){
      if(denyOnce){
        denyOnce=false;saved.refusedId=id;
        throw Object.assign(new Error('permission denied'),{code:'invalid_argument'});
      }
      saved.saleId=id;saved.sale=structuredClone(payload);return {id,...payload};
    },
  };
  const virtualConsole=new VirtualConsole();
  virtualConsole.on('jsdomError',e=>errors.push(e));
  const dom=new JSDOM(html,{url:'https://counter.example.test',runScripts:'dangerously',virtualConsole,
    beforeParse(w){
      w.Date.now=()=>Date.parse('2026-12-18T03:00:00Z');
      if(resume)w.localStorage.setItem('gs-checkout-id','reserve');
      w.GS_CONFIG={SUPABASE_URL:origin,SUPABASE_ANON_KEY:'public',STUDIOS:[{id:'hawthorn',name:'Auburn'}]};
      w.supabase={createClient:()=>client};
      w.eval(read('backend.js'));
      const use=w.claude.use;
      w.claude.use=async key=>key==='db'?Object.assign(await use(key),db):use(key);
      w.navigator.clipboard={writeText:async text=>{saved.receipt=text}};
    }});
  const w=dom.window,q=s=>w.document.querySelector(s),qa=s=>[...w.document.querySelectorAll(s)];
  const settle=async()=>{await new Promise(resolve=>setImmediate(resolve));if(errors.length)throw errors[0]};
  const click=s=>{assert(q(s),s);assert(!q(s).disabled,s);q(s).click()};
  const type=(s,text)=>{const el=q(s);el.focus();el.value=text;el.dispatchEvent(new w.Event('input'))};
  await settle();
  if(!resume){
    type('#name','Test');click('#next');type('#email','test@example.test');click('#next');
    assert.deepEqual(calls,{plant:1,shop:1});
  }
  return {w,q,qa,type,click,saved,calls,settle,resolvePhotos,stock,close:()=>w.close()};
}

(async()=>{
  {
    const b=await fixture(),{q,qa,type,click,w,saved}=b;
    try{
      assert(qa('[data-thumb]').every(el=>el.hidden));
      type('#scan','Acacia');const scan=q('#scan');scan.setSelectionRange(2,2);
      b.resolvePhotos();await b.settle();
      assert.equal(w.document.activeElement,scan);assert.equal(scan.selectionStart,2);
      assert.deepEqual(qa('.item img').map(img=>img.src),[plant,tube]);
      assert(!q('[data-count]'));assert.equal(q('.item img').loading,'lazy');
      click(card(2)+' img');click('[data-inc]');click('[data-inc]');click('[data-dec]');
      assert.equal(q(card(2)+' .left').textContent,'3 left');
      assert.equal(q('.basket .qtyn').textContent,'2');
      assert.equal(q('.basket img').src,plant);
      type('#scan','5120');q('#scan').dispatchEvent(new w.KeyboardEvent('keydown',{key:'Enter'}));
      assert.equal(q('#scan').value,'');
      assert.equal(q(card(1)+' img').src,cover);
      for(const n of [4,5,6])assert(q(card(n)+' [data-thumb]').hidden);
      const broken=q(card(3)+' [data-thumb]');
      broken.querySelector('img').dispatchEvent(new w.Event('error'));assert(broken.hidden);
      assert.deepEqual(qa('.basket img').map(img=>img.src),[plant,cover]);
      assert.equal(q('.total .num').textContent,'$61');
      assert.match(q(card(1)+' .price').textContent,/\$22\s+incl GST/);
      // $19.50 + $19.50 + $22. GST on the total is $5.55, one cent
      // more than summing the rounded GST on each unit.
      assert.match(q('.basket').textContent,/Subtotal ex GST\s*\$55\.45/);
      assert.match(q('.basket').textContent,/GST \(10%\)\s*\$5\.55/);
      assert(q('#next').compareDocumentPosition(q('.items')) & w.Node.DOCUMENT_POSITION_FOLLOWING);
      click('#next');await b.settle();
      assert.deepEqual(qa('.summary img').map(img=>img.src),[plant,cover]);
      assert.match(q('.summary').textContent,/14 cm ×2/);
      type('#note','For collection');click('[data-m=cash]');await b.settle();click('#finish');await b.settle();
      assert.deepEqual(saved.sale.lines,[
        {itemId:uid(2),name:items[1].name,price:19.5,qty:2,scientificName:species,plantSize:'14cm'},
        {itemId:uid(1),name:'Garden book',price:22,qty:1}]);
      assert.deepEqual(saved.hold.lines,saved.sale.lines);
      assert.equal(saved.sale.total,61);assert.equal(saved.sale.note,'For collection');
      click('#copyReceipt');await b.settle();
      assert.match(saved.receipt,/Garden book/);assert.match(saved.receipt,/TOTAL +\$61/);
      assert.match(saved.receipt,/Subtotal ex GST\s+\$55\.45/);
      assert.match(saved.receipt,/GST \(10%\)\s+\$5\.55/);
      assert.doesNotMatch(saved.receipt,/https?:|stock-thumb|data-thumb/);
      assert.deepEqual(b.calls,{plant:1,shop:1});
      click('#again');await b.settle();
      assert.equal(q('.daystrip .num').textContent,'1','Confirmed sale counts even without a new sales snapshot');
      assert(!q('#visitUndo'));
    }finally{b.close()}
  }
  {
    const b=await fixture({resume:true});
    try{
      b.resolvePhotos();await b.settle();
      const note=b.q('#note');b.type('#note','Retained');
      b.stock();await b.settle();
      assert.equal(b.w.document.activeElement,note);assert.equal(note.value,'Retained');
      assert.deepEqual(b.qa('.summary img').map(img=>img.src),[plant,tube,cover]);
      assert.match(b.q('.summary').textContent,/Older plant label/);
      assert.match(b.q('#app').textContent,/Total incl GST\s*\$56\.50/,'Resumed checkout retains saved prices, including manual lines');
      assert.deepEqual(b.calls,{plant:1,shop:1});
    }finally{b.close()}
  }
  {
    const b=await fixture({denyOnce:true});
    try{
      b.resolvePhotos();b.click(card(1));b.click('#next');await b.settle();
      b.click('[data-m=cash]');await b.settle();b.click('#finish');await b.settle();
      assert.equal(b.saved.sale,undefined);
      assert.match(b.q('[role=alert]').textContent,/do not take payment again/);
      assert(b.q('[data-m=cash]').disabled);
      assert(!b.q('#finish').disabled);
      assert.equal(b.w.localStorage.getItem('gs-checkout-id'),b.saved.refusedId);
      b.click('#finish');await b.settle();
      assert.equal(b.saved.saleId,b.saved.refusedId);
      assert.equal(b.saved.sale.total,22);
      assert.equal(b.saved.sale.method,'cash');
    }finally{b.close()}
  }
  {
    const b=await fixture({offline:true});
    try{
      b.click(card(1));b.click(card(3));b.click('#next');await b.settle();
      b.type('#note','No photos');b.resolvePhotos();await b.settle();
      assert(b.qa('[data-thumb]').every(el=>el.hidden));
      b.click('[data-m=cash]');await b.settle();b.click('#finish');await b.settle();
      assert.equal(b.saved.sale.total,34);assert.equal(b.saved.sale.note,'No photos');
      assert.deepEqual(b.calls,{plant:2,shop:1},'Only the adapter retry for a disconnected plant RPC');
    }finally{b.close()}
  }
  {
    const b=await fixture(),{type,click,q,saved}=b;
    try{
      b.resolvePhotos();await b.settle();
      type('#cName','One-off item');
      type('#cPrice','10.05');
      assert.match(q('#cPricePreview').textContent,/\$11\.06/);
      click('#cAdd');await b.settle();
      assert.equal(q('.basket .total .num').textContent,'$11.06');
      click('#next');await b.settle();
      assert.equal(saved.hold.lines[0].manual,true);
      assert.equal(saved.hold.lines[0].price,11.06);
      assert.equal(saved.hold.total,11.06);
    }finally{b.close()}
  }
  console.log('Sale thumbnails: chooser, basket, payment, pending holds, receipts and failed gallery reads passed.');
})().catch(error=>{console.error(error);process.exitCode=1});
