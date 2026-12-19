const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{JSDOM}=require('jsdom');
test('Home starts with the actual goal and actions; notes can be marked done, new sale remains a tap away',async()=>{
 const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
 const dom=new JSDOM(html,{url:'https://counter.example.test',runScripts:'outside-only',pretendToBeVisual:true}); const w=dom.window;let notes=[{id:'n1',studio:'hawthorn',day:'2026-12-18',at:Date.parse('2026-12-18T03:00:00Z'),kind:'note',body:'Check the Banksia order',done:false}];
 const data={sales:[{id:'s1',studio:'hawthorn',day:'2026-12-12',total:100,createdAt:Date.parse('2026-12-12T03:00:00Z'),method:'cash'},{id:'s2',studio:'hawthorn',day:'2026-12-19',total:80,createdAt:Date.parse('2026-12-19T03:00:00Z'),method:'cash'}],visits:[],notes};
 const Orig=w.Date;w.Date=class extends Orig{constructor(...a){super(...(a.length?a:['2026-12-19T05:00:00Z']))}static now(){return Orig.parse('2026-12-19T05:00:00Z')}};
 const listeners={};const snapshot=rows=>({docs:rows.map(({id,...r})=>({id,data:()=>r}))});
 const tables={items:[],sales:data.sales,visits:[],notes,plant_online_orders:[],plant_cart_orders:[{id:'p1',status:'paid',fulfilment:'pickup',paidAt:'2026-12-19T05:00:00Z',lineItems:[{scientific_name:'Acacia mearnsii',quantity:1}]}],customers:[],daily_history:[],movements:[]};
 const db={collection(table){const q={orderBy(){return q},limit(){return q},onSnapshot(fn){listeners[table]=fn;fn(snapshot(tables[table]||[]))},refresh:async()=>listeners[table]?.(snapshot(tables[table]||[]))};return q},getReports:async()=>({...data,notes}),listStoreOrders:async()=>[{id:'o',status:'paid',fulfilment_status:'unfulfilled',customer:{name:'Test'}}],setNoteDone:async(id,done)=>{notes=notes.map(n=>n.id===id?{...n,done}:n);tables.notes=notes;listeners.notes(snapshot(notes))},reconcileStockChanges:async()=>{},pendingCheckouts:async()=>[]};
 w.GS_CONFIG={HOME_ON_START:true,STUDIOS:[{id:'hawthorn',name:'Hawthorn'}]};w.claude={use:async kind=>kind==='db'?db:kind==='user'?{id:async()=>1,me:async()=>({email:'test@example.test'}),can:async()=>true}:null};
 assert.ok(html.includes(fs.readFileSync(path.join(__dirname,'../counter-home.js'),'utf8').trim()),'Home helper is bundled into index, with no separate cache dependency');w.eval(fs.readFileSync(path.join(__dirname,'../reports.js'),'utf8'));
 for(const match of html.matchAll(/<script>([\s\S]*?)<\/script>/g))w.eval(match[1]);
 const wait=()=>new Promise(r=>setTimeout(r,300));await wait();const d=w.document,app=d.getElementById('app');
 assert.match(app.textContent,/Studio home/);assert.match(app.textContent,/\$110/);assert.match(app.textContent,/\$30 to goal/);assert.match(app.textContent,/Acacia mearnsii/);assert.match(app.textContent,/Check the Banksia order/);
 app.querySelector('[data-done="n1"]').click();await wait();assert.doesNotMatch(app.textContent,/Check the Banksia order/);
 app.querySelector('[data-home-nav="sale"]').click();assert.match(app.textContent,/Who's buying/);dom.window.close();
});
