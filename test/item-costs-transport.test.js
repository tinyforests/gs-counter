const test=require('node:test'),assert=require('node:assert/strict');
const {browser,uuid,tick,until,clone}=require('./cost-test-browser');
const cost=(n,value='40.00')=>({id:uuid(n),unit_cost:value,updated_ms:10,updated_by:'admin@example.test'});

test('stewards and unauthenticated open-mode admins never query, write or subscribe to costs',async t=>{
  for(const options of [{role:'steward'},{openMode:true}]){
    const b=await browser(options);t.after(()=>b.dom.window.close());
    assert.equal(await b.user.isOwner(),false);
    await assert.rejects(()=>b.db.getItemCosts(),/signed-in admin/);
    await assert.rejects(()=>b.db.setItemCost(uuid(1),10),/signed-in admin/);
    await assert.rejects(()=>b.db.doc('item_costs/'+uuid(1)).update({unitCost:10}),/signed-in admin/);
    let denied=false;b.db.collection('item_costs').onSnapshot(()=>assert.fail('No cost snapshot for steward'),()=>denied=true);
    b.db.collection('items').onSnapshot(()=>{});await tick();
    assert.equal(denied,true);assert.equal(b.state.calls.some(c=>c.table==='item_costs'),false);assert.equal(b.state.channels.some(c=>c.table==='item_costs'),false);
  }
});
test('authenticated admin reads all current costs with small server caps and numeric mapping',async t=>{
  const b=await browser({costs:Array.from({length:1107},(_,i)=>cost(i+1)),serverCap:137});t.after(()=>b.dom.window.close());
  const rows=await b.db.getItemCosts();assert.equal(rows.length,1107);assert.equal(rows.at(-1).id,uuid(1107));assert.equal(rows[0].unitCost,40);assert.equal(rows[0].updatedAt,10);
  const reads=b.state.calls.filter(c=>c.table==='item_costs');assert.equal(reads.length,10);assert.ok(reads.every(c=>c.fields==='id,unit_cost,updated_ms,updated_by'));assert.equal(b.state.channels.length,0,'One-shot report reads do not subscribe');
});
test('cost saves use item ID and private mapping; zero is valid and invalid costs never write',async t=>{
  const b=await browser({costs:[cost(1)]});t.after(()=>b.dom.window.close());
  await b.db.setItemCost(uuid(1),0);await b.db.doc('item_costs/'+uuid(2)).set({unitCost:12.34});
  assert.equal(b.state.tables.item_costs.length,2);assert.equal(b.state.tables.item_costs[0].unit_cost,0);assert.equal(b.state.tables.item_costs[1].unit_cost,12.34);
  assert.equal(b.state.tables.item_costs[1].updated_by,'admin@example.test');assert.ok(Number.isSafeInteger(b.state.tables.item_costs[1].updated_ms));
  for(const invalid of [null,undefined,'12',NaN,Infinity,-1,1.234,100000000])await assert.rejects(()=>b.db.setItemCost(uuid(1),invalid),/Enter a cost/);
  assert.equal(b.state.writes.length,2);assert.ok(b.state.writes.every(c=>c.table==='item_costs'));assert.deepEqual(b.state.tables.sales,[]);
  assert.deepEqual(Object.keys(b.state.writes[0].payload).sort(),['id','unit_cost','updated_by','updated_ms']);
});
test('role downgrade clears private snapshots and closes their realtime channel',async t=>{
  const b=await browser({costs:[cost(1)]});t.after(()=>b.dom.window.close());let latest=null;
  b.db.collection('item_costs').onSnapshot(s=>latest=s.docs.map(d=>d.data()),()=>{});await until(()=>latest?.length===1);
  assert.ok(b.state.channels.some(c=>c.table==='item_costs'&&c.active));
  b.state.role='steward';await assert.rejects(()=>b.db.getItemCosts(),/signed-in admin/);
  assert.deepEqual(clone(latest),[]);assert.equal(await b.user.isOwner(),false);assert.equal(b.state.channels.some(c=>c.table==='item_costs'&&c.active),false);
  const calls=b.state.calls.filter(c=>c.table==='item_costs').length;await b.emit('item_costs');assert.equal(b.state.calls.filter(c=>c.table==='item_costs').length,calls);
});
test('an old private response cannot repopulate costs after an auth downgrade',async t=>{
  const b=await browser({costs:[cost(1)]});t.after(()=>b.dom.window.close());let release;
  b.state.hook=(call,result)=>call.table==='item_costs'?new Promise(resolve=>{release=()=>resolve(result)}):result;
  const pending=b.db.getItemCosts();const rejected=assert.rejects(()=>pending,/Cost access changed/);
  await until(()=>release);b.state.role='steward';await b.auth('TOKEN_REFRESHED');release();await rejected;
  assert.equal(await b.user.isOwner(),false);
});
test('cost failures are unavailable, not empty/zero; ordinary reports remain readable',async t=>{
  const b=await browser();t.after(()=>b.dom.window.close());
  b.state.hook=(call,result)=>call.table==='item_costs'?{data:null,error:{code:'42P01',message:'Table missing'}}:result;
  const report=await b.db.getReports({from:'2026-12-01',to:'2026-12-31',includeCosts:true});
  assert.equal(report.itemCosts,null);assert.match(report.costError,/could not be loaded/);assert.deepEqual(clone(report.sales),[]);
  const publicReport=await b.db.getReports({from:'2026-12-01',to:'2026-12-31'});assert.equal(Object.hasOwn(publicReport,'itemCosts'),false);
});
