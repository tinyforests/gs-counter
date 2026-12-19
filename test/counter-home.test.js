const test=require('node:test'),assert=require('node:assert/strict'),home=require('../counter-home.js');
test('same weekday baseline and 10% goal use Melbourne dates and non-voided in-studio sales',()=>{
 const d='2026-12-19',last='2026-12-12',s=(day,total,method='cash',other={})=>({day,total,method,studio:'hawthorn',createdAt:Date.parse(day+'T03:00:00Z'),...other});
 const data={sales:[s(last,100),s(last,50,'square-online'),s(last,100,'cash',{voided:true}),s(last,25,'cash',{studio:'mont-albert'}),s(d,70),s(d,10,'invoice'),s(d,20,'square-online')],visits:[{day:d,studio:'hawthorn'}],notes:[]};
 const x=home.summary(data,'hawthorn',d);assert.equal(x.last,10000);assert.equal(x.target,11000);assert.equal(x.recorded,8000);assert.equal(x.sales,2);assert.equal(x.visitors,3);assert.equal(x.invoices,1);
 assert.equal(home.summary({...data,sales:data.sales.filter(r=>r.day!==last)},'hawthorn',d).target,null);
 assert.equal(home.day(Date.parse('2026-12-18T13:01:00Z')),d);
});
test('followups include earlier open requests and yesterday notes but not completed or other studio entries',()=>{
 const rows=[{id:'a',studio:'hawthorn',day:'2026-12-18',kind:'note'},{id:'b',studio:'hawthorn',day:'2026-12-15',kind:'request'},{id:'c',studio:'hawthorn',day:'2026-12-18',kind:'request',done:true},{id:'d',studio:'mont-albert',day:'2026-12-18',kind:'note'},{id:'e',studio:'hawthorn',day:'2026-12-16',kind:'note'}];
 assert.deepEqual(home.followups(rows,'hawthorn','2026-12-19').map(n=>n.id),['b','a']);
});
