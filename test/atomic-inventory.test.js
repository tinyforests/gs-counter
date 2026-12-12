const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {database,steward}=require('./atomic-test-database');
const item='00000000-0000-4000-8000-000000000001';
const unknown='00000000-0000-4000-8000-000000000002';
const second='00000000-0000-4000-8000-000000000003';
const sale=(id,qty=1,price=25)=>({studio:'hawthorn',customerName:'Example Buyer',email:'buyer@example.test',method:'cash',total:qty*price,lines:[{itemId:id,qty,price,name:'Untrusted name'}]});
async function call(db,name,args){
 if(name==='counter_record_sale') {
   const existing=(await db.query('select public.counter_get_checkout($1) as c',[args[0]])).rows[0].c;
   if(!existing || existing.status!=='committed') {
     await db.query('select public.counter_prepare_checkout($1,$2)',args);
     await db.query('select public.counter_start_payment($1,$2)',[args[0],args[1].method]);
   }
 }
 const qs=args.map((_,i)=>'$'+(i+1)).join(',');
 return (await db.query(`select public.${name}(${qs}) as result`,args)).rows[0].result;
}
async function onHand(db,id=item){return Number((await db.query("select stock->>'hawthorn' as n from items where id=$1",[id])).rows[0].n);}
(async()=>{
 const db=await database();
 try{
  await db.query(`insert into items(id,name,price,stock) values($1,'One-off object',25,'{"hawthorn":3,"mont-albert":4}'),($2,'Uncounted plant',4.4,'{}'),($3,'Second object',10,'{"hawthorn":1}')`,[item,unknown,second]);
  await steward(db);
  const id=randomUUID(), request=sale(item);
  const result=await call(db,'counter_record_sale',[id,request]);
  assert.equal(result.total,25);assert.equal(result.lines[0].name,'One-off object');assert.equal(result.steward_email,'steward@example.test');
  assert.equal(await onHand(db),2);assert.equal(result.stock_effects[0].qty,1);
  await call(db,'counter_record_sale',[id,request]);assert.equal(await onHand(db),2,'Same sale retries never deduct twice');
  await assert.rejects(()=>call(db,'counter_record_sale',[id,sale(item,2)]),/already used|different details/);
  await assert.rejects(()=>call(db,'counter_record_sale',[randomUUID(),sale(item,3)]),/Not enough/);
  assert.equal(await onHand(db),2);
  await assert.rejects(()=>call(db,'counter_record_sale',[randomUUID(),sale(item,1,20)]),/price.*changed/);
  const discounted=sale(item,1,20);discounted.lines[0].priceOverride=true;discounted.lines[0].overrideReason='Agreed at counter';
  const discountedId=randomUUID();await call(db,'counter_record_sale',[discountedId,discounted]);assert.equal(await onHand(db),1);
  const voidId=randomUUID();await call(db,'counter_set_sale_void',[voidId,discountedId,true,false]);await call(db,'counter_set_sale_void',[voidId,discountedId,true,false]);assert.equal(await onHand(db),2,'Void retries restore once');
  await assert.rejects(()=>call(db,'counter_set_sale_void',[randomUUID(),discountedId,false,false]),/sale changed/i);
  await call(db,'counter_set_sale_void',[randomUUID(),discountedId,false,true]);assert.equal(await onHand(db),1);
  const unknownId=randomUUID();await call(db,'counter_record_sale',[unknownId,sale(unknown,2,4.4)]);
  assert.deepEqual((await db.query('select stock from items where id=$1',[unknown])).rows[0].stock,{});
  await call(db,'counter_adjust_stock',[randomUUID(),unknown,'hawthorn','count',5,null,'opening count']);
  await call(db,'counter_set_sale_void',[randomUUID(),unknownId,true,false]);assert.equal(await onHand(db,unknown),5,'Void never invents a stock effect for an untracked original sale');
  // Holds survive nominal expiry until payment is proven closed.
  await db.exec('reset role');
  await db.query("insert into commerce_reservations(order_id,item_id,quantity,expires_at) values($1,$2,1,now()-interval '1 day')",[randomUUID(),item]);
  await steward(db);
  await assert.rejects(()=>call(db,'counter_record_sale',[randomUUID(),sale(item)]),/reserved online/);
  await assert.rejects(()=>call(db,'counter_adjust_stock',[randomUUID(),item,'hawthorn','delta',-1,null,'remove']),/reserved online/);
  const addId=randomUUID();await call(db,'counter_adjust_stock',[addId,item,'hawthorn','delta',2,null,'delivery']);await call(db,'counter_adjust_stock',[addId,item,'hawthorn','delta',2,null,'delivery']);assert.equal(await onHand(db),3,'Receiving delta is idempotent');
  await assert.rejects(()=>call(db,'counter_adjust_stock',[randomUUID(),item,'hawthorn','count',9,1,'stale count']),/Stock changed/);
  const beforeSecond=await onHand(db,second);
  await assert.rejects(()=>call(db,'counter_stocktake',[randomUUID(),'hawthorn',[{itemId:second,mode:'count',value:5,expected:1},{itemId:item,mode:'count',value:9,expected:1}]]),/Stock changed/);
  assert.equal(await onHand(db,second),beforeSecond,'Entire stocktake rolls back on any stale count');
  await call(db,'counter_stocktake',[randomUUID(),'hawthorn',[{itemId:second,mode:'count',value:5,expected:1},{itemId:item,mode:'count',value:4,expected:3}]]);
  assert.equal(await onHand(db,second),5);assert.equal(await onHand(db),4);
  assert.equal((await db.query('select stock from items where id=$1',[item])).rows[0].stock['mont-albert'],4,'Closed studio history stays untouched');
  // Multi-line insufficient stock leaves every line and sale untouched.
  const batch=sale(second,1,10);batch.lines.push({itemId:item,qty:100,price:25});batch.total=2510;
  await assert.rejects(()=>call(db,'counter_record_sale',[randomUUID(),batch]),/Not enough/);assert.equal(await onHand(db,second),5);
  const manual={studio:'hawthorn',method:'cash',total:7,lines:[{itemId:null,name:'Ad hoc',price:7,qty:1}]};
  await assert.rejects(()=>call(db,'counter_record_sale',[randomUUID(),manual]),/explicitly marked manual/);
  manual.lines[0].manual=true;await call(db,'counter_record_sale',[randomUUID(),manual]);
  for(const bad of [0,-1,0.5,100001]) await assert.rejects(()=>call(db,'counter_record_sale',[randomUUID(),sale(item,bad)]),/Invalid quantity/);
  await assert.rejects(()=>call(db,'counter_record_sale',[randomUUID(),{...sale(item),studio:'mont-albert'}]),/Auburn studio/);
  // Old browser code cannot bypass the coordinator.
  await assert.rejects(()=>db.query("update items set stock='{}' where id=$1",[item]),/permission denied/);
  await assert.rejects(()=>db.query('update sales set voided=true where id=$1',[id]),/permission denied/);
  await db.query('update items set name=$1 where id=$2',['Edited object',item]);
  await db.query('update sales set email=$1 where id=$2',['receipt@example.test',id]);
  await assert.rejects(()=>db.query("insert into commerce_reservations(order_id,item_id,quantity) values($1,$2,1)",[randomUUID(),item]),/permission denied/);
  await steward(db,'outsider@example.test');
  await assert.rejects(()=>call(db,'counter_record_sale',[randomUUID(),sale(item)]),/Only signed-in stewards/);
  await db.exec('reset role; set role anon');
  await assert.rejects(()=>call(db,'counter_record_sale',[randomUUID(),sale(item)]),/permission denied/);
  assert.deepEqual(await call(db,'commerce_coordinator_status',[]),{version:1,enabled:false});
  console.log('PASS atomic SQL: idempotent sales/voids/receiving, held reservations, atomic rollback, stale counts, metadata privileges, no unknown-stock invention, studio restrictions and auth.');
 } finally {await db.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
