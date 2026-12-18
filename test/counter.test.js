const assert = require('node:assert/strict');
const {JSDOM}=require('jsdom');const fs=require('fs');const path=require('path').join(__dirname,'..')+'/';
// --- fake supabase-js: tables as arrays of rows, chainable query builder ---
const T={stewards:[{email:'michele@gardenerandson.com',name:'Michele',role:'steward'}],items:[],sales:[],movements:[],visits:[],notes:[],plant_online_orders:[],
  // as migrate-notion.sql would leave them
  customers:[
    {id:'c1',name:'Kim & Daryl Example',email:'kim@example.com',phone:'0400 000 001',note:'[Notion purchase links]\nVintage planter — price not recorded\n[/Notion purchase links]',from_notion:true,shop_known:false,since:'2025-11-05'},
    {id:'c2',name:'Lori',email:null,phone:'0400 000 002',note:null,from_notion:true,shop_known:true,since:'2026-03-27'}],
  daily_history:[
    {day:'2026-10-15',studio:'mont-albert',total:80,day_type:'Steady',source:'notion-steward-logs'},
    {day:'2026-10-16',studio:'mont-albert',total:13,day_type:'Quiet',source:'notion-steward-logs'}]};
const listeners=[];
function from(table){
  const q={_f:[],_op:null,_payload:null,
    select(){q._op='select';return q;}, order(){return q;}, limit(){return q;}, range(from,to){q._range=[from,to];return q;},
    eq(c,v){q._f.push(r=>String(r[c])===String(v));return q;},
    insert(row){q._op='insert';q._payload=row;return q;},
    delete(){q._op='delete';return q;},
    update(patch){q._op='update';q._payload=patch;return q;},
    maybeSingle(){return q._run().then(res=>({data:(res.data||[])[0]||null,error:res.error}));},
    _run(){
      const match=()=>{ const rows=T[table].filter(r=>q._f.every(f=>f(r))); return q._range ? rows.slice(q._range[0],q._range[1]+1) : rows; };
      if(q._op==='insert'){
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
const atomicRpc = require("./atomic-rpc-stub")(T,listeners);
const saleRpcCalls = []; let loseFirstSaleResponse = true;
const sbClient={from, async rpc(name,args){
  if(name === "counter_record_sale") saleRpcCalls.push(structuredClone(args));
  const result = await atomicRpc(name,args);
  if(name === "counter_record_sale" && loseFirstSaleResponse){ loseFirstSaleResponse=false; throw new Error("network response lost after commit"); }
  return result;
},
  channel(){const ch={on(ev,cfg,fn){listeners.push(t=>{if(t===cfg.table)fn();});return ch;},subscribe(){return ch;}};return ch;},
  auth:{getSession:async()=>({data:{session:{user:{id:'u-1',email:'michele@gardenerandson.com'}}}}),
        onAuthStateChange:cb=>{authCb=cb;}, signInWithOtp:async()=>({error:null}), signOut:async()=>({error:null})}};

const html=fs.readFileSync(path+'index.html','utf8')
  .replace(/<script src="https:\/\/cdn[^"]*"><\/script>/,'')
  .replace('<script src="config.js"></script>','')
  .replace(/<script src="reports\.js(?:\?[^"\s]*)?"><\/script>/,()=>'<script>'+fs.readFileSync(path+'reports.js','utf8')+'</script>')
  .replace(/<script src="backend\.js(?:\?[^"\s]*)?"><\/script>/,'<script>'+fs.readFileSync(path+'backend.js','utf8')+'</script>');
const dom=new JSDOM(html,{runScripts:'dangerously',pretendToBeVisual:true,url:'https://counter.gardenerandson.com/',beforeParse(w){
  // Pin the sale to a trading day after automatic visitor counting starts.
  const RealDate=w.Date, now=RealDate.parse('2026-12-18T02:00:00Z');
  w.Date=class extends RealDate{constructor(...args){super(...(args.length?args:[now]))}static now(){return now}};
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
(async()=>{ try{
  await wait(300);
  console.log('gate gone:', !d.getElementById('gsGate'));
  console.log('1', q('h1').textContent);
  d.querySelector('[data-studio="mont-albert"]').click(); await wait(80);
  console.log('2', q('h1').textContent, '| walk-in button gone:', !d.getElementById('walkin'), '| next disabled with no name:', d.getElementById('next').disabled);
  d.querySelector('[data-view="stock"]').click(); await wait(40);
  d.getElementById('nName').value='Wombat, small'; d.getElementById('nPrice').value='85';
  q('#nPrice').dispatchEvent(new W.Event('input'));
  assert.match(q('#nPricePreview').textContent,/\$93\.50/);
  d.getElementById('nAdd').click(); await wait(120);
  assert.equal(T.items[0].price,93.5,'Counter-only items store the GST-inclusive unit price');
  console.log('3 item row:', JSON.stringify(T.items[0]));
  // sale by tag number
  d.querySelector('[data-view="sale"]').click(); await wait(40);
  const n=d.getElementById('name'); n.value='Kim'; n.dispatchEvent(new W.Event('input'));
  await wait(40);
  const sug=[...d.querySelectorAll('#suggest button')];
  assert.equal(sug.length,1); assert.match(sug[0].textContent,/on the list · has email/);
  console.log('2a Notion customer suggested:', sug.map(b=>b.textContent.trim()));
  sug[0].click(); await wait(60);
  assert.equal(d.getElementById('email'),null); assert.ok(d.getElementById('scan')); assert.match(d.getElementById('customerHistory').textContent,/Vintage planter/);
  console.log('2b after tapping it:', q('h1').textContent, '| email prefilled:', S_email(d));
  // The off-list adder has to sit ABOVE the item grid: below it, selling an
  // untagged plant meant scrolling past every item in the studio.
  const custom=d.querySelector('details.custom'), grid=d.querySelector('.items');
  assert.ok(custom&&grid,'expected both the off-list block and the item grid');
  assert.ok(custom.compareDocumentPosition(grid)&4,'off-list block must come before the item grid');
  assert.equal(custom.hasAttribute('open'),false,'it should start closed while items match');
  const sc0=d.getElementById('scan'); sc0.value='zzzz'; sc0.dispatchEvent(new W.Event('input')); await wait(60);
  assert.ok(d.querySelector('details.custom').hasAttribute('open'),'a search matching nothing should open it');
  console.log('2c off-list adder sits above the grid, and opens itself when nothing matches');
  const sc0b=d.getElementById('scan'); sc0b.value=''; sc0b.dispatchEvent(new W.Event('input')); await wait(60);
  assert.ok(d.querySelector('.items'),'clearing the search should bring the grid back');
  // back out to the name step (items -> contact -> name) and start a clean sale
  d.getElementById('back').click(); await wait(40);
  d.getElementById('back').click(); await wait(40);
  const phoneName=d.getElementById('name'); phoneName.value='Lori'; phoneName.dispatchEvent(new W.Event('input'));
  d.querySelector('#suggest button').click(); await wait(40);
  assert.equal(d.getElementById('phone').value,'0400 000 002'); assert.equal(d.getElementById('email').value,'');
  d.getElementById('back').click(); await wait(40);
  const n1b=d.getElementById('name'); n1b.value='Kim'; n1b.dispatchEvent(new W.Event('input'));
  d.getElementById('next').click(); await wait(30);
  d.getElementById('email').value='kim@example.com'; d.getElementById('email').dispatchEvent(new W.Event('input'));
  d.getElementById('phone').value='0412 345 678'; d.getElementById('phone').dispatchEvent(new W.Event('input'));
  d.getElementById('next').click(); await wait(40);
  assert.match(q('.item .price').textContent,/\$85\s+ex GST/);
  const sc=d.getElementById('scan'); sc.value='001'; sc.dispatchEvent(new W.KeyboardEvent('keydown',{key:'Enter'})); await wait(60);
  function checkTotals(text) {
    assert.match(text,/Subtotal ex GST\s*\$85\b/);
    assert.match(text,/GST \(10%\)\s*\$8\.50/);
    assert.match(text,/Total incl GST\s*\$93\.50/);
  }
  checkTotals(q('.basket').textContent);
  assert.match(q('#next').textContent,/\$93\.50/);
  console.log('4 basket:', (q('.total')||{}).textContent);
  d.getElementById('next').click(); await wait(40);
  checkTotals(q('#app').textContent);
  d.querySelector('[data-m="square"]').click(); await wait(30);
  d.getElementById('note').value='asked about a front garden'; d.getElementById('note').dispatchEvent(new W.Event('input'));
  d.getElementById('finish').click(); await wait(250);
  assert.ok(d.getElementById('receipt'));
  assert.equal(saleRpcCalls.length,2,'Lost response retries the atomic RPC');
  assert.deepEqual(saleRpcCalls[0],saleRpcCalls[1],'Retry keeps the exact ID and payload');
  assert.equal(T.sales.length,1,'Uncertain transport produces exactly one sale');
  assert.equal(T.sales[0].lines[0].price,93.5);
  assert.equal(T.sales[0].total,93.5,'Retrying does not add GST again');
  console.log('5 receipt button:', !!d.getElementById('receipt'));
  if(d.getElementById('receipt')){ d.getElementById('receipt').click(); await wait(30);
    const m=decodeURIComponent((W.__mailto||'').split('&body=')[1]||'');
    assert.match(W.__mailto,/^mailto:kim%40example.com\?/);
    assert.match(m,/Subtotal ex GST\s+\$85\b/);
    assert.match(m,/GST \(10%\)\s+\$8\.50/);
    assert.match(m,/TOTAL\s+\$93\.50/);
    console.log('5a mailto to:', (W.__mailto||'').slice(0,40));
    console.log('5b receipt:\n'+m.split('\n').map(l=>'    '+l).join('\n')); }
  console.log('5c', q('h1').textContent, '| sale row:', JSON.stringify(T.sales[0]));
  q('#again').click(); await wait(50);
  assert.equal(q('.daystrip .num').textContent,'1','Retry and receipt count the sale once');
  assert.equal(T.visits.length,0,'Sales never insert a second, manual visitor');
  assert.equal(q('#visitUndo'),null,'Cannot undo a buyer with the manual button');
  const repeatedSalesSnapshot=async()=>{listeners.forEach(l=>l('sales'));await wait(80)};
  await repeatedSalesSnapshot();
  assert.equal(q('.daystrip .num').textContent,'1');
  T.sales[0].voided=true;await repeatedSalesSnapshot();
  assert.equal(q('.daystrip .num').textContent,'0','Void removes the buyer');
  T.sales[0].voided=false;await repeatedSalesSnapshot();
  assert.equal(q('.daystrip .num').textContent,'1','Restoring counts the buyer once');
  // stock: stocktake then receive
  d.querySelector('[data-view="stock"]').click(); await wait(60);
  d.getElementById('startCount').click(); await wait(40);
  const c=d.querySelector('[data-count]'); c.value='12'; c.dispatchEvent(new W.Event('input'));
  d.getElementById('save').click(); await wait(250);
  console.log('6 stock:', JSON.stringify(T.items[0].stock), '| movement:', T.movements[0].type, T.movements[0].net_units);
  d.querySelector('[data-add]').click(); await wait(400);
  console.log('7 after receive 5:', JSON.stringify(T.items[0].stock), '| moves:', T.movements.length);
  // second studio must not clobber the first
  d.getElementById('changeStudio').click(); await wait(40);
  d.querySelector('[data-studio="hawthorn"]').click(); await wait(80);
  d.querySelector('[data-view="stock"]').click(); await wait(60);
  d.getElementById('startCount').click(); await wait(40);
  const c2=d.querySelector('[data-count]'); c2.value='3'; c2.dispatchEvent(new W.Event('input'));
  d.getElementById('save').click(); await wait(250);
  console.log('8 both studios:', JSON.stringify(T.items[0].stock));
  // sales log + void restores stock
  d.querySelector('[data-view="log"]').click(); await wait(60);
  d.querySelectorAll('[data-s]')[0].click(); await wait(60);
  console.log('9 log:', q('.stats').textContent.replace(/\s+/g,' ').trim());
  d.querySelector('[data-void]').click(); await wait(250);
  console.log('10 after void:', T.sales[0].voided, JSON.stringify(T.items[0].stock));
  console.log('11 csv button present:', !!d.getElementById('csv'));
  assert.equal(d.querySelector('[data-receipt]'),null);
  console.log('12 voided sale offers no receipt:', !d.querySelector('[data-receipt]'));
  // a sale with no email at all: the done screen should offer to add one
  d.querySelector('[data-view="sale"]').click(); await wait(40);
  const n2=d.getElementById('name'); n2.value='Daryl'; n2.dispatchEvent(new W.Event('input'));
  d.getElementById('next').click(); await wait(30);
  d.getElementById('skip').click(); await wait(40);
  const sc2=d.getElementById('scan'); sc2.value='001'; sc2.dispatchEvent(new W.KeyboardEvent('keydown',{key:'Enter'})); await wait(60);
  d.getElementById('next').click(); await wait(40);
  d.querySelector('[data-m="cash"]').click(); await wait(30);
  d.getElementById('finish').click(); await wait(250);
  console.log('13 no-email sale offers an email box:', !!d.getElementById('lateEmail'));
  d.getElementById('lateEmail').value='daryl@example.com';
  d.getElementById('saveEmail').click(); await wait(250);
  const daryl=T.sales.find(x=>x.customer_name==='Daryl');
  assert.ok(daryl.lines.length); assert.ok(daryl.lines.every(l => l.itemId && l.name && l.qty > 0 && Number.isFinite(l.price)));
  assert.equal(daryl.email,'daryl@example.com'); assert.ok(W.__mailto.includes('daryl'));
  console.log('14 email written back onto the sale:', daryl && daryl.email, '| receipt opened:', (W.__mailto||'').includes('daryl'));
  d.querySelector('[data-view="log"]').click(); await wait(60);
  console.log('15 live sale offers a resend:', !!d.querySelector('[data-receipt]'));

  console.log('15a sale attributed to:', T.sales.map(x=>x.steward_email));
  const rec=[...d.querySelectorAll('.sale .t')].map(e=>e.textContent).filter(t=>/Recorded by/.test(t));
  console.log('15b shown in the sales book:', rec[0] || 'MISSING');
  // the Notion history shows beside the sales book, and new faces join the list
  const banner=[...d.querySelectorAll('.banner')].find(b=>/Before the counter/.test(b.textContent));
  assert.ok(banner); assert.match(banner.textContent,/\$93 over 2 logged days/); assert.match(banner.textContent,/Assigned to Mont Albert/);
  assert.ok(T.customers.some(c=>c.name==='Daryl' && c.email==='daryl@example.com'));
  console.log('16 history note:', banner?banner.textContent.replace(/\s+/g,' ').trim().slice(0,150):'MISSING');
  console.log('17 customer list now:', (T.customers||[]).map(c=>[c.name,c.email||'-',c.from_notion?'notion':'new',c.shop_known?'shop':'-'].join('/')));
  T.sales.push({...daryl,id:'older-daryl',created_ms:daryl.created_ms-10000,email:'outdated@example.com'});
  listeners.forEach(l=>l('sales')); await wait(80);
  d.querySelector('[data-view="sale"]').click(); await wait(40);
  const lookup=d.getElementById('name'); lookup.value='Daryl'; lookup.dispatchEvent(new W.Event('input'));
  const choice=[...d.querySelectorAll('#suggest button')].find(b=>b.querySelector('span').textContent==='Daryl');
  choice.click(); await wait(40); d.getElementById('back').click(); await wait(40);
  assert.equal(d.getElementById('email').value,'daryl@example.com');
  console.log('18 newest sale contact wins over older sales');
  d.querySelector('[data-view="log"]').click(); await wait(40);
  d.querySelector('[data-s="hawthorn"]').click(); await wait(40);
  assert.ok(![...d.querySelectorAll('.banner')].some(b=>/Before the counter/.test(b.textContent)));
  d.querySelector('[data-s="mont-albert"]').click(); await wait(40);
  assert.ok([...d.querySelectorAll('.banner')].some(b=>/Assigned to Mont Albert/.test(b.textContent)));
  console.log('19 history follows the assigned studio filter');
  // --- front page: visitor counter, notes, newsletter ---
  // the previous step left the sale mid-flow; walk back to the first step
  d.querySelector('[data-view="sale"]').click(); await wait(60);
  for (let i=0; i<4 && !d.getElementById('visitAdd'); i++) {
    const b=d.getElementById('back'); if(!b) break; b.click(); await wait(50);
  }
  console.log('20 day strip on the front page:', !!d.getElementById('visitAdd'));
  assert.ok(d.getElementById('visitAdd'));
  assert.equal(q('.daystrip .num').textContent,'2','Two recorded sales at this studio');
  d.getElementById('visitAdd').click(); await wait(120);
  d.getElementById('visitAdd').click(); await wait(120);
  d.getElementById('visitAdd').click(); await wait(120);
  assert.equal(T.visits.length,3); assert.equal(d.querySelector('.daystrip .num').textContent,'5');
  // every tap is stamped with the studio this device is set to and who tapped it
  assert.ok(T.visits.every(v=>v.steward_email==='michele@gardenerandson.com' && v.day && v.studio));
  assert.equal(new Set(T.visits.map(v=>v.studio)).size,1);
  console.log('21 after three taps:', T.visits.length, '| shown:', d.querySelector('.daystrip .num').textContent);
  d.getElementById('visitUndo').click(); await wait(150);
  assert.equal(T.visits.length,2); assert.equal(d.querySelector('.daystrip .num').textContent,'4');
  console.log('22 after undo:', T.visits.length, '| shown:', d.querySelector('.daystrip .num').textContent);

  d.getElementById('goNote').click(); await wait(60);
  const nb=d.getElementById('noteBody'); nb.value='Asked for a small Banksia, back Friday';
  nb.dispatchEvent(new W.Event('input')); await wait(30);
  d.querySelector('[data-kind="request"]').click(); await wait(60);
  const nb2=d.getElementById('noteBody'); nb2.value='Asked for a small Banksia, back Friday'; nb2.dispatchEvent(new W.Event('input')); await wait(20);
  d.getElementById('save').click(); await wait(200);
  assert.equal(T.notes.length,1); assert.equal(T.notes[0].kind,'request'); assert.equal(T.notes[0].done,false);
  assert.equal(T.notes[0].steward_email,'michele@gardenerandson.com');
  console.log('23 note saved:', JSON.stringify(T.notes.map(n=>[n.kind,n.body,n.steward_email,n.done])));
  d.getElementById('back').click(); await wait(60);
  assert.match(d.getElementById('goNote').textContent,/\(1\)/);
  console.log('24 open-request count on the button:', (d.getElementById('goNote')||{}).textContent);

  d.getElementById('goNews').click(); await wait(60);
  d.getElementById('nlName').value='Bev'; d.getElementById('nlName').dispatchEvent(new W.Event('input'));
  const ne=d.getElementById('nlEmail'); ne.value='bev@example.com'; ne.dispatchEvent(new W.Event('input')); await wait(30);
  d.getElementById('join').click(); await wait(250);
  assert.ok(T.customers.some(c=>c.email==='bev@example.com' && c.newsletter && c.source==='counter' && c.newsletter_at));
  console.log('25 newsletter:', JSON.stringify(T.customers.filter(c=>c.newsletter).map(c=>[c.name,c.email,c.source])));
  // an existing customer should be flagged, not duplicated
  const ne2=d.getElementById('nlEmail'); ne2.value='kim@example.com'; ne2.dispatchEvent(new W.Event('input')); await wait(30);
  d.getElementById('join').click(); await wait(250);
  assert.equal(T.customers.filter(c=>c.email==='kim@example.com' && c.newsletter).length,1);
  assert.equal(T.customers.filter(c=>c.name==='kim@example.com').length,0);
  console.log('26 existing customer flagged, not duplicated:', T.customers.length, 'rows;',
    JSON.stringify(T.customers.filter(c=>c.newsletter).map(c=>c.name)));
}catch(e){process.exitCode=1;console.error('TEST ERR',e.message,e.stack.split('\n')[1]);} })();
