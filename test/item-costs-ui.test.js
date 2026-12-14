const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {browser,uuid,tick,until}=require('./cost-test-browser');
const scope={window:{}};vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../reports.js'),'utf8'),scope);
const {unitMargin,marginSummary}=scope.window.GSReports;
const item=n=>({id:uuid(n),name:'Synthetic item '+n,price:110,sku:String(n),stock:{hawthorn:2},archived:false,low_at:0});
const cost=(n,value)=>({id:uuid(n),unit_cost:value,updated_ms:10,updated_by:'admin@example.test'});
const sale=(id,price,qty=1,extra={})=>({id:'sale-'+id,total:price*qty,lines:[{itemId:uuid(id),name:'Synthetic item '+id,price,qty}],voided:false,...extra});
function input(b,selector,value){const el=b.d.querySelector(selector);assert.ok(el,selector);el.value=value;el.dispatchEvent(new b.w.Event('input',{bubbles:true}));return el;}
async function stock(b){await until(()=>b.d.getElementById('name'));b.d.querySelector('[data-view="stock"]').click();await until(()=>b.d.querySelector('[data-open]'));}

test('GST, quantity, zero cost, missing cost and current-cost estimates use the right denominator',()=>{
  const unit=unitMargin(110,40);assert.equal(unit.revenue,100);assert.equal(unit.margin,60);assert.equal(unit.percentage,60);
  assert.equal(unitMargin(0,0).percentage,null);assert.equal(unitMargin(110,null),null);assert.equal(unitMargin(110,-1),null);
  const sales=[sale(1,110,2),sale(2,55),sale(3,22),sale(1,999,1,{voided:true})];
  const summary=marginSummary(sales,[{id:uuid(1),unitCost:40},{id:uuid(2),unitCost:0}]);
  assert.equal(summary.revenue,250);assert.equal(summary.cost,80);assert.equal(summary.margin,170);assert.equal(summary.percentage,68);
  assert.equal(summary.missingLines,1);assert.equal(summary.missingUnits,1);assert.equal(summary.items.find(i=>i.id===uuid(3)).cost,null);
  assert.ok(Math.abs(summary.coverage-275/297*100)<1e-8);
  assert.equal(marginSummary([sale(1,110)],[{id:uuid(1),unitCost:45}]).margin,55,'Current costs deliberately revalue past sales');
});
test('mismatched discounts, shipping and invalid lines exclude the entire sale, not only its difference',()=>{
  for(const total of [99,121]){
    const result=marginSummary([sale(1,110,1,{total})],[{id:uuid(1),unitCost:40}]);
    assert.equal(result.revenue,0);assert.equal(result.cost,0);assert.equal(result.margin,0);assert.equal(result.coverage,0);assert.equal(result.items.length,0);
    assert.equal(result.unmatchedSales,1);assert.equal(result.unmatchedRevenue,total*100/110);
  }
  const result=marginSummary([sale(1,110),sale(2,10,1,{total:-10}),sale(3,22,1,{lines:[{itemId:uuid(3),price:22,qty:null}]})],[{id:uuid(1),unitCost:40}]);
  assert.equal(result.margin,60);assert.equal(result.negativeSales,1);assert.equal(result.invalidLines,1);assert.equal(result.unmatchedSales,1);assert.ok(result.coverage<=100);
});
test('stewards have no cost controls and make no private table request',async t=>{
  const b=await browser({role:'steward',fullUI:true,items:[item(1)],costs:[cost(1,40)]});t.after(()=>b.dom.window.close());await stock(b);
  b.d.querySelector('[data-open]').click();assert.equal(b.d.querySelector('[data-item-cost]'),null);assert.equal(b.d.getElementById('missingCosts'),null);
  assert.equal(b.state.calls.some(c=>c.table==='item_costs'),false);assert.deepEqual(b.errors,[]);
});
test('admin item editor saves a private cost independently of unsaved item metadata',async t=>{
  const b=await browser({fullUI:true,items:[item(1)],costs:[cost(1,40)]});t.after(()=>b.dom.window.close());await stock(b);await until(()=>b.d.getElementById('missingCosts').textContent.includes('(0)'));
  b.d.querySelector('[data-open]').click();assert.equal(b.d.querySelector('[data-cost-input]').value,'40');assert.match(b.d.querySelector('[data-cost-margin]').textContent,/\$60.*60\.0%/);
  input(b,'[data-f="name"]','Unsaved item name');input(b,'[data-cost-input]','-5');b.d.querySelector('[data-save-cost]').click();await tick();assert.equal(b.state.writes.length,0);
  input(b,'[data-cost-input]','45.25');b.d.querySelector('[data-save-cost]').click();await until(()=>b.d.querySelector('[data-cost-message]').textContent==='Current cost saved.');
  assert.equal(b.state.tables.item_costs[0].unit_cost,45.25);assert.equal(b.d.querySelector('[data-f="name"]').value,'Unsaved item name');assert.equal(b.state.tables.items[0].name,'Synthetic item 1');
  assert.ok(b.state.writes.every(c=>c.table==='item_costs'));assert.deepEqual(b.errors,[]);
});
test('bulk missing costs preserve drafts during realtime, accept zero and retain uncertain saves for retry',async t=>{
  const b=await browser({fullUI:true,items:[item(1),item(2),item(3)],costs:[cost(1,40)]});t.after(()=>b.dom.window.close());await stock(b);await until(()=>b.d.getElementById('missingCosts').textContent.includes('(2)'));
  b.d.getElementById('missingCosts').click();assert.equal(b.d.querySelectorAll('[data-bulk-cost]').length,2);
  input(b,`[data-bulk-cost="${uuid(2)}"]`,'0');input(b,`[data-bulk-cost="${uuid(3)}"]`,'8.50');await b.emit('items');
  assert.equal(b.d.querySelector(`[data-bulk-cost="${uuid(3)}"]`).value,'8.50');
  let failed=false;b.state.hook=(call,result)=>{if(call.op==='upsert'&&call.payload.id===uuid(3)&&!failed){failed=true;return {data:null,error:{message:'Network failed after commit'}}}return result};
  b.d.getElementById('saveCosts').click();await until(()=>b.d.getElementById('costMessage')?.textContent.includes('1 could not be saved'));
  assert.equal(b.state.tables.item_costs.find(c=>c.id===uuid(2)).unit_cost,0);assert.equal(b.d.querySelector(`[data-bulk-cost="${uuid(3)}"]`).value,'8.50');
  b.d.getElementById('saveCosts').click();await until(()=>b.d.getElementById('costMessage')?.textContent==='1 cost saved.');
  assert.equal(b.state.tables.item_costs.length,3);assert.equal(b.d.querySelectorAll('[data-bulk-cost]').length,0);
  assert.equal(b.w.localStorage.getItem('item_costs'),null);assert.deepEqual(b.errors,[]);
});
test('admin reports show coverage and item/period margins, invalidate changed costs, and erase them on downgrade',async t=>{
  const b=await browser({fullUI:true,items:[item(1)],costs:[cost(1,40)]});t.after(()=>b.dom.window.close());await stock(b);await until(()=>b.d.getElementById('missingCosts').textContent.includes('(0)'));
  const timestamp=Date.now();
  b.state.tables.sales.push({id:uuid(10),created_ms:timestamp,day:null,studio:'hawthorn',customer_name:'Synthetic buyer',lines:[{itemId:uuid(1),name:'Synthetic item',price:110,qty:1}],total:110,item_count:1,method:'cash',note:null,voided:false});
  b.d.querySelector('[data-view="reports"]').click();await until(()=>b.d.querySelector('[data-margin-total="margin"]'));
  assert.equal(b.d.querySelector('[data-margin-total="margin"] strong').textContent,'$60.00');assert.match(b.d.querySelector('[data-report-margins]').textContent,/current item costs/);
  assert.ok(b.d.querySelector('[data-margin-table="period"]'));assert.ok(b.d.querySelector('[data-margin-table="item"]'));
  await b.db.setItemCost(uuid(1),45);assert.equal(b.d.querySelector('[data-margin-total="margin"]'),null);assert.match(b.d.querySelector('[data-report-margins]').textContent,/Costs changed/);
  b.d.querySelector('[data-report-action="reload"]').click();await until(()=>b.d.querySelector('[data-margin-total="margin"]'));
  assert.equal(b.d.querySelector('[data-margin-total="margin"] strong').textContent,'$55.00');
  b.state.role='steward';await b.auth('TOKEN_REFRESHED');assert.equal(b.d.querySelector('[data-report-margins]'),null);
  b.d.querySelector('[data-view="stock"]').click();b.d.querySelector('[data-open]').click();assert.equal(b.d.querySelector('[data-item-cost]'),null);assert.deepEqual(b.errors,[]);
});
test('a report in flight cannot restore costs invalidated by a concurrent save',async t=>{
  const b=await browser({fullUI:true,items:[item(1)],costs:[cost(1,40)]});t.after(()=>b.dom.window.close());await stock(b);await until(()=>b.d.getElementById('missingCosts').textContent.includes('(0)'));
  const original=b.db.getReports.bind(b.db);let release,received=false;
  const gate=new Promise(resolve=>{release=resolve});
  b.db.getReports=async options=>{const result=await original(options);received=true;await gate;return result};
  b.d.querySelector('[data-view="reports"]').click();await until(()=>received);
  await b.db.setItemCost(uuid(1),45);release();
  await until(()=>b.d.querySelector('[data-report-margins]')?.textContent.includes('Costs changed'));
  assert.equal(b.d.querySelector('[data-margin-total="margin"]'),null);assert.deepEqual(b.errors,[]);
});
