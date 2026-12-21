// Exercise the real Counter page and signed-in adapter. No transport leaves the fixture.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {test}=require('node:test');
const {JSDOM,VirtualConsole}=require('jsdom');
const read=name=>fs.readFileSync(path.join(__dirname,'..',name),'utf8');
const html=read('index.html').replace(/<script src="([^"]+)"><\/script>/g,(_,url)=>{
  const name=url.split('?')[0];
  return ['backend.js','reports.js','plant-species.js','plant-picker.js'].includes(name)
    ? '<script>'+read(name)+'</script>' : '';
});

function fixture(w,role='steward'){
  const uuid=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
  const sent={state:'sent',sent_at:'2026-12-21T01:15:00Z'};
  const order=(n,patch={})=>({
    id:uuid(n),customer_name:'Casey Green',customer_email:'casey@example.test',scientific_name:'Themeda triandra',
    plant_size:'14cm',quantity:1,total_cents:2200,paid_at:'2026-12-21T01:10:00Z',
    fulfilment:'pickup',pickup_studio:'hawthorn',status:'paid',stripe_livemode:true,...patch
  });
  const tables={
    plant_cart_orders:[order(1,{customer_name:'Taylor Hart',customer_email:'taylor@example.test',
      line_items:[{scientific_name:'Indigofera australis',plant_size:'14cm',quantity:1}]})],
    plant_online_orders:[
      order(1),order(2,{fulfilment:'post',pickup_studio:null}),order(3,{customer_email:'not an address'}),
      order(4,{customer_email:null}),order(5,{pickup_studio:'other'}),order(6,{stripe_livemode:false}),
      order(7,{status:'pending'}),order(8),order(9),order(10),order(11),order(12),order(13)
    ]
  };
  const status=(n,patch={})=>({order_id:uuid(n),order_type:'single',thanks:sent,ready:null,can_notify:true,...patch});
  const rows=[status(1,{thanks:null}),status(1,{order_type:'cart'}),...[2,3,4,5,6,7].map(n=>status(n)),
    status(8,{can_notify:false}),status(9,{ready:{state:'pending',sent_at:null}}),
    status(10,{ready:{state:'leased',sent_at:null}}),status(11,{ready:sent}),status(12,{ready:{state:'review',sent_at:null}})];
  const state=w.plantFixture={tables,rows,uuid,requests:[],reads:0,timers:new Map(),sent};
  const set=w.setTimeout.bind(w),clear=w.clearTimeout.bind(w);
  let timer=-100;
  w.setTimeout=(fn,ms,...args)=>{
    if(ms!==10000)return set(fn,ms,...args);
    state.timers.set(--timer,fn);
    return timer;
  };
  w.clearTimeout=id=>state.timers.delete(id)||clear(id);
  w.GS_CONFIG={SUPABASE_URL:'https://example.invalid',SUPABASE_ANON_KEY:'fixture',REQUIRE_SIGN_IN:true,
    STUDIOS:[{id:'hawthorn',name:'Hawthorn',addr:'140 Auburn Road'}]};
  const user={id:uuid(101),email:'steward@example.test'};
  w.supabase={createClient:()=>({
    auth:{getSession:async()=>({data:{session:{user}}}),onAuthStateChange(){}},
    channel(){return {on(){return this},subscribe(){return this}}},
    from(table){
      const filters=[];
      return {
        select(){return this},eq(k,v){filters.push(o=>o[k]===v);return this},order(){return this},
        range(){return this},limit(){return this},gte(){return this},lte(){return this},or(){return this},
        maybeSingle:async()=>({data:{...user,role},error:null}),
        then(ok,fail){
          const data=(tables[table]||[]).filter(o=>filters.every(f=>f(o)));
          const response=state.badTable===table?{error:{message:'offline'}}:{data,error:null};
          return Promise.resolve(response).then(ok,fail);
        }
      };
    },
    async rpc(name,args){
      if(['counter_pending_checkouts','store_list_orders'].includes(name))return {data:[]};
      if(name==='plant_mail_status'){
        state.reads++;
        if(state.readError)return {error:{message:'unavailable'}};
        return {data:JSON.parse(JSON.stringify(state.rows))};
      }
      state.requests.push({name,args:JSON.parse(JSON.stringify(args))});
      if(name!=='plant_notify_ready')throw Error('Unexpected mutation '+name);
      const row=rows.find(r=>r.order_id===args.p_order_id && r.order_type===args.p_order_type);
      if(state.delay)await state.delay;
      row.ready={state:'pending',sent_at:null};
      row.can_notify=false;
      if(state.lost)throw Error('Lost acknowledgement');
      return {data:JSON.parse(JSON.stringify(row))};
    }
  })};
}
async function settle(){await new Promise(resolve=>setTimeout(resolve,12))}
async function boot(t,role){
  const errors=[],virtualConsole=new VirtualConsole();
  virtualConsole.on('jsdomError',e=>errors.push(e));
  const dom=new JSDOM(html,{url:'https://counter.example.test',runScripts:'dangerously',pretendToBeVisual:true,
    virtualConsole,beforeParse(w){fixture(w,role)}});
  t.after(()=>{dom.window.close();assert.deepEqual(errors,[])});
  const w=dom.window,d=w.document,q=s=>d.querySelector(s),f=w.plantFixture;
  const card=(type,n=1)=>q('[data-plant-mail="'+type+':'+f.uuid(n)+'"]');
  const action=(type,kind='ask',n)=>card(type,n)?.querySelector('[data-plant-mail-action="'+kind+'"]');
  const db=await w.claude.use('db');
  await settle();
  return {w,d,f,q,card,action,db};
}
async function open(b){
  b.q('[data-view="stock"]').click();
  b.q('#onlinePlantOrders').open=true;
  await settle();
}
async function poll(f){
  assert.equal(f.timers.size,1);
  const [key,fn]=[...f.timers][0];
  f.timers.delete(key);fn();await settle();
}

test('only verified live pickups are actionable and the Home shortcut opens the same queue',async t=>{
  const b=await boot(t),{q,d,card,action,f}=b;
  q('[data-view="home"]').click();await settle();
  q('[data-home-nav="plants"]').click();await settle();
  assert(q('#onlinePlantOrders').open);
  assert.equal(d.querySelectorAll('[data-plant-mail-action="ask"]').length,2);
  assert(action('cart'));assert(action('single'));
  assert.equal(action('cart').textContent,'Send collection notice');
  assert.match(card('cart').textContent,/Thank-you email · Sent/);
  assert.match(card('single').textContent,/No automatic thank-you/);
  for(let i=2;i<=13;i++)assert(!action('single','ask',i),'Order '+i+' must have no notify action');
  for(const [index,label] of [[9,'Queued'],[10,'Sending'],[11,'Sent'],[12,'Needs review']])
    assert.match(card('single',index).textContent,new RegExp('Collection email · '+label));
  assert.match(card('single',13).textContent,/status unavailable/);
  assert.equal(f.requests.length,0);
});

test('explicit confirmation survives rerenders, cancels safely, submits one ID and polls without sending twice',async t=>{
  const b=await boot(t),{w,d,q,card,action,f,db}=b;await open(b);
  const snapshot=JSON.stringify(f.tables);
  action('cart').click();
  assert.equal(d.activeElement,action('cart','cancel'));
  assert.equal(action('cart','send').textContent,'Send collection email');
  assert.match(card('cart').textContent,/Taylor Hart.*taylor@example.test.*140 Auburn Road, Hawthorn/s);
  assert.equal(f.timers.size,0);
  await db.collection('sales').refresh();
  assert(q('#onlinePlantOrders').open);assert(action('cart','send'));
  assert.equal(d.activeElement,action('cart','cancel'));
  action('cart','send').dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  assert.equal(d.activeElement,action('cart'));
  action('single').click();action('single','cancel').click();
  assert.equal(f.requests.length,0);
  let release;f.delay=new Promise(resolve=>{release=resolve});
  action('cart').click();
  const send=action('cart','send');send.click();send.click();
  assert(q('#refreshPlantOrders').disabled);assert(!action('cart','send'));
  await db.collection('sales').refresh();
  assert.equal(f.requests.length,1);
  assert.deepEqual(f.requests[0],{name:'plant_notify_ready',args:{p_order_type:'cart',p_order_id:f.uuid(1)}});
  release();await settle();
  assert.match(card('cart').textContent,/Collection email · Queued/);
  assert(!action('cart'));assert(action('single'));
  f.rows[1].ready=f.sent;
  await poll(f);
  assert.match(card('cart').textContent,/Collection email · Sent/);
  for(let i=1;i<6;i++)await poll(f);
  assert.equal(f.timers.size,0,'Polling is bounded even with another queued email');
  assert.equal(f.requests.length,1);assert.equal(JSON.stringify(f.tables),snapshot);
});

test('a lost reply never repeats a send, refresh reconciles it and stale or partial status fails closed',async t=>{
  const b=await boot(t),{q,card,action,f}=b;await open(b);f.lost=true;
  action('single').click();action('single','send').click();await settle();
  assert.equal(f.requests.length,1);assert.equal(f.requests[0].args.p_order_type,'single');
  assert.match(q('#plantMailNotice').textContent,/Couldn’t confirm/);
  assert(!action('single'));
  const refresh=async()=>{q('#refreshPlantOrders').click();await settle();assert(q('#onlinePlantOrders').open)};
  await refresh();assert.match(card('single').textContent,/Collection email · Queued/);
  f.readError=true;await refresh();assert(!action('cart'));
  f.readError=false;f.rows.push(f.rows[1]);await refresh();assert(!action('cart'));
  f.rows.pop();f.badTable='plant_cart_orders';await refresh();assert(!action('cart'));
  f.badTable=null;await refresh();assert(action('cart'));assert(!action('single'));
  assert.equal(f.requests.length,1);
});

test('a refreshed recipient invalidates the previous confirmation',async t=>{
  const b=await boot(t),{action,db,f,card}=b;await open(b);
  action('cart').click();
  const old=action('cart','send');
  f.tables.plant_cart_orders[0].customer_email='changed@example.test';
  await db.collection('plant_cart_orders').refresh();
  assert(!action('cart','send'));assert(!old.isConnected);
  old.click();assert.equal(f.requests.length,0);
  action('cart').click();
  assert.match(card('cart').textContent,/changed@example.test/);
  assert(action('cart','send'));
  assert.equal(f.requests.length,0);
});

test('read-only accounts cannot read mail status or queue through the adapter',async t=>{
  const b=await boot(t,'observer');await open(b);
  assert(!b.action('single'));assert.equal(b.f.reads,0);
  await assert.rejects(b.db.plantMailStatus());
  await assert.rejects(b.db.notifyPlantReady('cart',b.f.uuid(1)));
  assert.equal(b.f.requests.length,0);
});
