const assert = require('node:assert/strict');
const {JSDOM}=require('jsdom');const fs=require('fs');const path=require('path').join(__dirname,'..')+'/';
// --- fake supabase-js: tables as arrays of rows, chainable query builder ---
const T={stewards:[{email:'michele@gardenerandson.com',name:'Michele',role:'steward'}],items:[],sales:[],movements:[],visits:[],notes:[],plant_online_orders:[],plant_cart_orders:[],
  // as migrate-notion.sql would leave them
  customers:[
    {id:'c1',name:'Kim & Daryl Example',email:'kim@example.com',phone:'0400 000 001',note:'[Notion purchase links]\nVintage planter — price not recorded\n[/Notion purchase links]',from_notion:true,shop_known:false,since:'2025-11-05'},
    {id:'c2',name:'Lori',email:null,phone:'0400 000 002',note:null,from_notion:true,shop_known:true,since:'2026-03-27'}],
  daily_history:[
    {day:'2026-10-15',studio:'mont-albert',total:80,day_type:'Steady',source:'notion-steward-logs'},
    {day:'2026-10-16',studio:'mont-albert',total:13,day_type:'Quiet',source:'notion-steward-logs'}]};
const listeners=[]; const failures = new Set();
let rejectNextItem=false;
function from(table){
  const q={_f:[],_op:null,_payload:null,
    select(){q._op='select';return q;}, order(){return q;}, limit(){return q;}, range(from,to){q._range=[from,to];return q;},
    eq(c,v){q._f.push(r=>String(r[c])===String(v));return q;},
    insert(row){q._op='insert';q._payload=row;return q;},
    delete(){q._op='delete';return q;},
    update(patch){q._op='update';q._payload=patch;return q;},
    maybeSingle(){return q._run().then(res=>({data:(res.data||[])[0]||null,error:res.error}));},
    _run(){
      if (failures.has(table)) return Promise.resolve({data:null,error:{message:'Simulated unavailable table'}});
      const match=()=>{ const rows=T[table].filter(r=>q._f.every(f=>f(r))); return q._range ? rows.slice(q._range[0],q._range[1]+1) : rows; };
      if(q._op==='insert'){
        if(table==='items' && rejectNextItem){rejectNextItem=false;return Promise.resolve({data:null,error:{code:'23505',message:'Duplicate plant size'}});}
        const rows=Array.isArray(q._payload)?q._payload:[q._payload];
        for(const r of rows){
          const pk = table==='daily_history' ? 'day' : 'id';
          if(T[table].some(x=>x[pk]===r[pk])) return Promise.resolve({data:null,error:{message:'duplicate key value violates unique constraint'}});
          if(table==='customers'&&T[table].some(x=>(x.name||'').toLowerCase()===(r.name||'').toLowerCase())) return Promise.resolve({data:null,error:{message:'duplicate key value violates unique constraint "customers_name_key"'}});
          if(table==='items'&&r.sku&&T[table].some(x=>x.sku===r.sku)) return Promise.resolve({data:null,error:{message:'duplicate key value violates unique constraint "items_sku_key"'}});
          T[table].push(JSON.parse(JSON.stringify(r)));
        }
        listeners.forEach(l=>l(table));
        return Promise.resolve({data:rows,error:null});
      }
      if(q._op==='delete'){
        if(!q._f.length) return Promise.resolve({data:null,error:{message:'unfiltered delete refused by test harness'}});
        const keep=T[table].filter(r=>!q._f.every(f=>f(r)));
        const removed=T[table].length-keep.length; T[table].length=0; T[table].push(...keep);
        listeners.forEach(l=>l(table));
        return Promise.resolve({data:{removed},error:null});
      }
      if(q._op==='update'){
        const rows=match();
        if(!q._f.length) return Promise.resolve({data:null,error:{message:'unfiltered update refused by test harness'}});
        rows.forEach(r=>Object.assign(r,JSON.parse(JSON.stringify(q._payload))));
        listeners.forEach(l=>l(table));
        return Promise.resolve({data:rows,error:null});
      }
      return Promise.resolve({data:match(),error:null});
    },
    then(res,rej){return q._run().then(res,rej);}
  };
  return q;
}
let authCb=null;
const sbClient={from, rpc:require("./atomic-rpc-stub")(T,listeners),
  channel(){const ch={on(ev,cfg,fn){listeners.push(t=>{if(t===cfg.table)fn();});return ch;},subscribe(){return ch;}};return ch;},
  auth:{getSession:async()=>({data:{session:{user:{id:'u-1',email:'michele@gardenerandson.com'}}}}),
        onAuthStateChange:cb=>{authCb=cb;}, signInWithOtp:async()=>({error:null}), signOut:async()=>({error:null})}};

const html=fs.readFileSync(path+'index.html','utf8')
  .replace(/<script src="https:\/\/cdn[^"]*"><\/script>/,'')
  .replace('<script src="config.js"></script>','')
  .replace(/<script src="plant-species\.js(?:\?[^"\s]*)?"><\/script>/,()=>'<script>'+fs.readFileSync(path+'plant-species.js','utf8')+'</script>')
  .replace(/<script src="plant-picker\.js(?:\?[^"\s]*)?"><\/script>/,()=>'<script>'+fs.readFileSync(path+'plant-picker.js','utf8')+'</script>')
  .replace(/<script src="backend\.js(?:\?[^"\s]*)?"><\/script>/,'<script>'+fs.readFileSync(path+'backend.js','utf8')+'</script>');
const dom=new JSDOM(html,{runScripts:'dangerously',pretendToBeVisual:true,url:'https://counter.gardenerandson.com/',beforeParse(w){
  w.GS_CONFIG={SUPABASE_URL:'x',SUPABASE_ANON_KEY:'y',REQUIRE_SIGN_IN:true,STUDIOS:[{id:'mont-albert',name:'Mont Albert',addr:'2 Churchill Street'},{id:'hawthorn',name:'Hawthorn',addr:'140 Auburn Road'}]};
  w.supabase={createClient:()=>sbClient};
  w.crypto={randomUUID:()=>'id-'+Math.random().toString(36).slice(2,10)};
  w.onerror=(m,s,l,c,e)=>{process.exitCode=1;console.error('ONERROR',m);};
  w.confirm=()=>true;
  w.prompt=()=>'5'; w.URL.createObjectURL=()=>'blob:x'; w.URL.revokeObjectURL=()=>{};
}});
const d=dom.window.document,W=dom.window,wait=ms=>new Promise(r=>setTimeout(r,ms));
// catch the receipt instead of letting jsdom try to open Mail
d.addEventListener('click',e=>{const a=e.target.closest&&e.target.closest('a[href^="mailto:"]');if(a){W.__mailto=a.getAttribute('href');e.preventDefault();}},true);
const q=s=>d.querySelector(s);
const S_email=doc=>{const i=doc.getElementById('email');return i?(i.value||'(blank)'):'(skipped the contact step)';};

// Same isolated Supabase harness as counter.test.js. No production writes.
function selectPlant(prefix, scientificName) {
  const search=d.getElementById(prefix+'PlantFind');
  search.value=scientificName; search.dispatchEvent(new W.Event('input'));
  const button=[...d.querySelectorAll('#'+prefix+'PlantPicker button')].find(b=>b.textContent.startsWith(scientificName+' — '));
  assert.ok(button, 'Exact scientific name is searchable: '+scientificName);
  button.click();
}
function selectSize(prefix,size) { const el=d.getElementById(prefix+'Size');el.value=size;el.dispatchEvent(new W.Event('change')); }
(async()=>{ try {
  T.plant_online_orders.push(
    {id:'paid-plant',status:'paid',stripe_livemode:true,scientific_name:'Themeda triandra',plant_size:'tubestock',quantity:2,total_cents:'2745',fulfilment:'post',customer_name:'Example <Buyer>',customer_email:'buyer@example.test',shipping_details:{address:{line1:'1 Example Street',city:'Hawthorn',postal_code:'3122'}},paid_at:'2026-12-09T00:00:00Z'},
    {id:'pending-plant',status:'pending',stripe_livemode:true,scientific_name:'Never display pending',plant_size:'14cm',quantity:1,total_cents:2200},
    {id:'test-plant',status:'paid',stripe_livemode:false,scientific_name:'Never display sandbox',plant_size:'14cm',quantity:1,total_cents:2200}
  );
  T.plant_cart_orders.push(
    {id:'paid-cart',status:'paid',stripe_livemode:true,line_items:[
      {scientific_name:'Acacia acinacea',plant_size:'tubestock',quantity:2},
      {scientific_name:'Dianella revoluta <test>',plant_size:'tubestock',quantity:3}
    ],total_cents:3595,fulfilment:'post',paid_at:'2026-12-09T01:00:00Z'},
    {id:'pending-cart',status:'pending',stripe_livemode:true,line_items:[{scientific_name:'Never pending cart'}],total_cents:1395},
    {id:'sandbox-cart',status:'paid',stripe_livemode:false,line_items:[{scientific_name:'Never sandbox cart'}],total_cents:1395}
  );
  await wait(300);
  d.querySelector('[data-studio="mont-albert"]').click(); await wait(30);
  d.querySelector('[data-view="stock"]').click(); await wait(30);
  const preorders=d.getElementById('onlinePlantOrders');
  assert.match(preorders.textContent,/Payment totals include GST/);
  assert.match(preorders.textContent,/Themeda triandra/);assert.match(preorders.textContent,/\$27\.45/,'Paid queue displays the final total including GST');
  assert.match(preorders.textContent,/1 Example Street/);assert.match(preorders.textContent,/Example <Buyer>/);
  assert.doesNotMatch(preorders.textContent,/Never display pending/);assert.equal(preorders.querySelector('Buyer'),null);
  assert.doesNotMatch(preorders.textContent,/Never display sandbox/);
  assert.match(preorders.textContent,/Acacia acinacea/);
  assert.match(preorders.textContent,/Dianella revoluta <test>/);
  assert.equal(preorders.querySelector('test'),null,'Cart botanical names are escaped');
  assert.match(preorders.textContent,/\$35\.95/,'Multi-line total includes postage once');
  assert.doesNotMatch(preorders.textContent,/Never pending cart|Never sandbox cart/);
  assert.match(preorders.querySelector('.mv').textContent,/Acacia acinacea/,'Newest order appears first across both tables');
  assert.equal(T.sales.length,0,'Reading online orders creates no Counter sales');
  T.plant_online_orders.push({id:'second-paid',status:'paid',stripe_livemode:true,scientific_name:'Bulbine bulbosa',plant_size:'14cm',quantity:1,total_cents:2200,fulfilment:'pickup',pickup_studio:'hawthorn',customer_name:'Collection Buyer'});
  d.getElementById('refreshPlantOrders').click();await wait(30);
  assert.match(d.getElementById('onlinePlantOrders').textContent,/Bulbine bulbosa/);
  assert.match(d.getElementById('onlinePlantOrders').textContent,/140 Auburn Road/);
  failures.add('plant_cart_orders');
  d.getElementById('refreshPlantOrders').click();await wait(30);
  assert.match(d.getElementById('onlinePlantOrders').textContent,/Some online preorders could not load/,'Other table success does not hide a cart load error');
  assert.match(d.getElementById('onlinePlantOrders').textContent,/Acacia acinacea/,'Failure preserves the previous cart snapshot');
  failures.clear();
  d.getElementById('refreshPlantOrders').click();await wait(30);
  assert.doesNotMatch(d.getElementById('onlinePlantOrders').textContent,/could not load/,'Successful refresh clears both errors');

  assert.equal(W.GS_PLANT_SPECIES.plants.length,340);
  assert.equal(new Set(W.GS_PLANT_SPECIES.plants.map(p=>p.scientificName)).size,340);
  assert.equal(W.GS_PLANT_SPECIES.pricesIncludeGst,true);
  assert.equal(W.GS_PLANT_SPECIES.formats[0].postage,13.95);
  assert.match(q('#nSize').textContent,/\$4\.40\s+incl GST/);
  assert.match(q('#nPlantPicker').textContent,/\$22(?:\.00)?\s+incl GST/);
  const scientificName='Arthropodium strictum';
  selectPlant('n',scientificName);
  d.getElementById('nAdd').click(); await wait(20);
  assert.equal(T.items.length,0,'Selecting a species never creates a free item');
  selectSize('n','14cm'); assert.equal(Number(q('#nPrice').value),22);
  assert.match(q('#nPricePreview').textContent,/\$22\b.*\$2 GST/);
  if (process.env.COUNTER_PREVIEW) {
    d.querySelectorAll('input').forEach(input => input.setAttribute('value', input.value));
    d.querySelectorAll('option').forEach(option => option.toggleAttribute('selected', option.selected));
    d.querySelector('#nPlantPicker details').open = true;
    d.getElementById('toast').classList.add('hidden');
    fs.writeFileSync(process.env.COUNTER_PREVIEW, dom.serialize().replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, ''));
  }
  d.getElementById('nPrice').value='0';
  d.getElementById('nAdd').click(); await wait(20);
  assert.equal(T.items.length,0,'Zero-price botanical items blocked');
  selectSize('n','14cm');
  d.getElementById('nAdd').click(); await wait(80);
  assert.equal(T.items.length,1);
  const item=T.items[0];
  assert.equal(item.scientific_name,scientificName); assert.equal(item.plant_size,'14cm');
  assert.equal(item.price,22); assert.equal(item.stock,undefined,'No stock is invented');
  selectPlant('n',scientificName); selectSize('n','14cm'); d.getElementById('nPrice').value='99';
  d.getElementById('nAdd').click(); await wait(60);
  assert.equal(T.items.length,1); assert.equal(item.price,22,'Duplicate keeps existing price');
  const editor=d.querySelector('.item-edit'); assert.ok(editor);
  assert.equal(Number(editor.querySelector('[data-f="price"]').value),22);
  editor.querySelector('[data-f="price"]').value='0'; editor.querySelector('[data-save]').click(); await wait(20);
  assert.equal(item.price,22,'Mapped plants cannot be repriced free in editor');
  editor.querySelector('[data-f="price"]').value='19.5'; editor.querySelector('[data-save]').click(); await wait(60);
  assert.equal(item.price,19.50,'A $19.50 plant price saves as $19.50 including GST');
  d.querySelector('[data-view="sale"]').click(); await wait(30);
  const name=d.getElementById('name');name.value='Kim';name.dispatchEvent(new W.Event('input'));await wait(20);
  d.querySelector('#suggest button').click();await wait(30);
  assert.match(q('.item .price').textContent,/\$19\.50\s+incl GST/);
  selectPlant('c',scientificName);selectSize('c','14cm');d.getElementById('cPrice').value='99';
  d.getElementById('cAdd').click();await wait(30);
  assert.equal(T.items.length,1);assert.match(d.querySelector('.basket').textContent,/\$19\.50/,'Sale preserves the custom saved price');
  const qualified='Arthropodium strictum s.l.';
  selectPlant('c',qualified);selectSize('c','tubestock');assert.equal(Number(q('#cPrice').value),4.40);
  assert.match(q('#cPricePreview').textContent,/\$4\.40\b.*\$0\.40 GST/);
  d.getElementById('cAdd').click();await wait(80);
  assert.equal(T.items.length,2);assert.equal(T.items[1].scientific_name,qualified);
  assert.match(q('.basket').textContent,/Subtotal ex GST\s*\$21\.73/);
  assert.match(q('.basket').textContent,/GST \(10%\)\s*\$2\.17/);
  assert.match(q('.basket').textContent,/Total incl GST\s*\$23\.90/);
  d.getElementById('next').click();await wait(20);d.querySelector('[data-m="cash"]').click();await wait(20);d.getElementById('finish').click();await wait(80);
  assert.equal(T.sales.length,1);assert.equal(T.sales[0].total,23.90,'Sale sums saved GST-inclusive prices without adding GST again');
  assert.deepEqual(T.sales[0].lines.map(l=>[l.scientificName,l.plantSize,l.price]),[[scientificName,'14cm',19.50],[qualified,'tubestock',4.40]]);
  assert.equal(T.items[0].stock,undefined,'Untracked stock remains untracked');assert.equal(T.items[1].stock,undefined);
  // Opening the separate plant form never promotes an existing item draft.
  d.querySelector('[data-view="stock"]').click();
  assert.equal(q('#itemFind').type,'search');
  assert.equal(q('#nNewItem').getAttribute('aria-expanded'),'false');
  q('#nNewItem').click();
  assert.equal(q('#nNewItem').getAttribute('aria-expanded'),'true');
  assert.equal(q('#nCategory').value,'');
  assert.deepEqual([...q('#nCategory').options].map(option=>option.value),['','objects','books','tools']);
  q('#nCategory').value='objects';
  q('#nCategory').dispatchEvent(new W.Event('change'));
  assert.equal(q('#nAdd').textContent,'Publish item');
  q('#nName').value='Private customer label';
  q('#nNewPlant').click();
  assert.equal(q('#nCategory').disabled,true);
  assert.equal(q('#nCategory').value,'');
  assert.equal(q('#nNewItem').getAttribute('aria-expanded'),'false');
  assert.equal(q('#nNewPlant').getAttribute('aria-expanded'),'true');
  assert.equal(q('#nBotanical').value,'');
  assert.ok(q('#nBotanical').closest('details').open);
  assert.match(q('#nPlantPicker').textContent,/Plants of Place for enquiries/);
  assert.match(q('#nPlantPicker').textContent,/positive count/);
  const fresh="Correa alba 'Winter Glow'";
  const entry=q('#nBotanical');
  selectSize('n','14cm');
  for(const invalid of ['', 'https://example.test','a@example.test','Call 0412 123 456','<b>','Correa 14cm','1','a'.repeat(151)]){
    entry.value=invalid;q('#nAdd').click();await wait(1);assert.equal(T.items.length,2);
  }
  entry.value="  Correa    alba 'Winter Glow'   ";
  for(const invalid of ['0','-10','1.2.3','9.231','1e2','100000000']){
    q('#nPrice').value=invalid;q('#nAdd').click();await wait(1);assert.equal(T.items.length,2);
  }
  q('#nPrice').value='23.65';
  q('#nPrice').dispatchEvent(new W.Event('input'));
  assert.match(q('#nPricePreview').textContent,/\$23\.65 incl GST/);
  listeners.forEach(fn=>fn('items'));await wait(10);
  assert.equal(q('#nBotanical'),entry,'Realtime changes preserve the plant draft');
  q('#nAdd').click();q('#nAdd').click();
  assert.ok(q('#nAdd').disabled && entry.disabled && q('#nNewPlant').disabled);
  await wait(40);
  assert.equal(T.items.length,3);
  assert.equal(T.items[2].scientific_name,fresh);assert.equal(T.items[2].name,fresh+' · 14 cm pot');
  assert.equal(T.items[2].price,23.65,'No added GST on custom plant price');assert.equal(T.items[2].stock,undefined);
  assert.ok(q('[data-f="plantSize"]').readOnly);
  assert.equal(new URL(q('.item-edit a').href).searchParams.get('plant'),fresh);
  q('#nNewPlant').click();q('#nBotanical').value=fresh.toUpperCase();
  selectSize('n','14cm');q('#nAdd').click();await wait(10);
  assert.equal(T.items.length,3,'Case variations reuse the same size');
  q('#nPlantFind').value='winter glow';q('#nPlantFind').dispatchEvent(new W.Event('input'));
  assert.equal(q('.plant-picker-results button').textContent,fresh);
  q('.plant-picker-results button').click();selectSize('n','tubestock');q('#nAdd').click();await wait(30);
  assert.equal(T.items[3].scientific_name,fresh);assert.equal(T.items[3].plant_size,'tubestock');
  q('#nName').value="Correa alba";q('#nPrice').value='34';q('#nAdd').click();await wait(30);
  assert.equal(T.items[4].scientific_name,undefined,'Ordinary stock stays unlinked even with a botanical name');

  d.querySelector('[data-view="sale"]').click();await wait(10);
  q('#name').value='Kim';q('#name').dispatchEvent(new W.Event('input'));q('#suggest button').click();
  q('#cNewItem').click();
  assert.equal(q('#cCategory').disabled,true);
  q('#cKeep').click();
  assert.equal(q('#cCategory').disabled,false);
  q('#cCategory').value='books';
  q('#cCategory').dispatchEvent(new W.Event('change'));
  assert.equal(q('#cAdd').textContent,'Publish & add to sale');
  q('#cKeep').click();
  assert.equal(q('#cCategory').disabled,true);
  assert.equal(q('#cCategory').value,'');
  q('#cNewPlant').click();q('#cBotanical').value='Acacia × Test';selectSize('c','tubestock');
  assert.equal(q('#cKeep').checked,true);
  rejectNextItem=true;q('#cAdd').click();await wait(30);
  assert.equal(T.items.length,5);assert.equal(q('.basket'),null,'Conflict never becomes a sale-only line');
  assert.match(q('#toast').textContent,/already saved/);assert.equal(q('#cAdd').disabled,false);
  assert.equal(q('#cBotanical').value,'Acacia × Test');
  q('#cAdd').click();await wait(40);
  assert.equal(T.items.length,6);assert.equal(T.items[5].scientific_name,'Acacia × Test');
  assert.equal(T.items[5].plant_size,'tubestock');assert.equal(T.items[5].price,4.40);
  q('#cNewPlant').click();q('#cBotanical').value='Hakea example';selectSize('c','14cm');
  q('#cKeep').click();assert.match(q('#cPlantPicker').textContent,/only in the sale/);
  q('#cAdd').click();await wait(20);assert.equal(T.items.length,6);
  q('#next').click();await wait(20);q('[data-m="cash"]').click();await wait(20);q('#finish').click();await wait(50);
  assert.equal(T.sales[1].lines[0].scientificName,'Acacia × Test');
  assert.equal(T.sales[1].lines[1].scientificName,undefined);
  assert.equal(T.sales[1].lines[1].itemId,null);
  assert.equal(T.sales[1].lines[1].price,22,'A sale-only 14 cm plant also includes GST exactly once');
  assert.equal(T.sales[1].total,26.40);

  // Exercise the real category picker and backend adapter up to the mock RPC.
  const originalRpc=sbClient.rpc, publications=[];
  sbClient.rpc=async (name,args)=>{
    if(name!=='counter_create_shop_item')return originalRpc(name,args);
    publications.push(structuredClone(args));
    T.items.push({id:args.p_id,name:args.p_name,price:args.p_price,sku:args.p_sku,archived:false,stock:{}});
    return {status:200,data:{id:args.p_id,category:args.p_category,published:true},error:null};
  };
  q('[data-view="stock"]').click();
  q('#nNewItem').click();
  q('#nCategory').value='objects';
  q('#nCategory').dispatchEvent(new W.Event('change'));
  q('#nName').value='Cricket stumps';
  q('#nPrice').value='80';
  q('#nPrice').dispatchEvent(new W.Event('input'));
  assert.match(q('#nPricePreview').textContent,/\$88\b/);
  q('#nAdd').click();await wait(80);
  assert.equal(publications.length,1);
  assert.equal(publications[0].p_category,'objects');
  assert.equal(publications[0].p_price,88,'The published price matches the preview and includes GST once');
  assert.match(q('.item-row .c-price').textContent,/\$80\s+ex GST/);
  assert.equal(Number(q('.item-edit [data-f="price"]').value),80);
  q('#nNewItem').click();
  q('#nName').value='Book';
  q('#nPrice').value='50';
  for(const [category, gross] of [['books',50],['tools',55],['books',50]]) {
    q('#nCategory').value=category;
    q('#nCategory').dispatchEvent(new W.Event('change'));
    assert.ok(q('#nPricePreview').textContent.startsWith('$'+gross+' incl GST'));
  }
  q('#nAdd').click();await wait(80);
  assert.equal(publications[1].p_category,'books');
  assert.equal(publications[1].p_price,50);
  console.log('PASS: new species, canonical cultivars and sizes, real-time draft retention, duplicate races, enquiry wording, editable prices, plain items and sale-only lines.');
  console.log('PASS: 340 species, GST-inclusive format prices and online totals, exact taxonomy/size mapping, positive price required, duplicate reuse, custom-price preservation, no invented stock, sale snapshots.');
} catch(e) { console.error(e);process.exitCode=1; } finally { dom.window.close(); } })();
