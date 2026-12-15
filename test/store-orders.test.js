const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const root = path.join(__dirname, '..');
const tick = () => new Promise(resolve => setImmediate(resolve));
async function until(check) { for(let i=0;i<200;i++){if(check())return;await tick();}throw Error('Order UI did not reach the expected state'); }
const copy = value => JSON.parse(JSON.stringify(value));
const pickup = '00000000-0000-4000-8000-000000000001';
const shipping = '00000000-0000-4000-8000-000000000002';
const pending = '00000000-0000-4000-8000-000000000003';

async function boot({signedIn=true,initialOrders=null}={}) {
  const base={status:'paid',fulfilment_status:'unfulfilled',customer:{name:'Example customer',email:'customer@example.test',phone:'0400 000 000'},
    fulfilment_hold:false,fulfilment_hold_version:0,hold_reason:null,held_by:null,held_at:null,fulfilment_hold_events:[],
    lines:[{itemId:'item',name:'Example book',price:25,qty:1}],total_cents:2500,shipping_cents:0,created_at:'2026-12-12T00:00:00Z'};
  const orders=initialOrders?copy(initialOrders):[{...copy(base),id:pickup,fulfilment:'pickup'},
    {...copy(base),id:shipping,fulfilment:'shipping',total_cents:4500,shipping_cents:2000,
      customer:{...copy(base.customer),name:'<img src=x onerror=alert(1)>',address:{line1:'1 Example Road',line2:'Unit 2',city:'Exampleville',state:'VIC',postcode:'3000',country:'AU'}}},
    {...copy(base),id:pending,fulfilment:'pickup',status:'processing',payment_id:'payment-example'}];
  const calls=[], ledger=new Map();
  const state={lostReplies:0,listFails:false,conflict:false,holdCycle:false,commits:0};
  const client={
    from(table){
      assert.notEqual(table,'store_orders','Private orders must only use authorised RPCs');
      const q={select(){return q},eq(){return q},order(){return q},range(){return q},limit(){return q},
        maybeSingle:async()=>({data:signedIn?{email:'steward@example.test',name:'Example steward',role:'steward'}:null,error:null}),
        then(resolve,reject){return Promise.resolve({data:[],error:null}).then(resolve,reject)}};
      return q;
    },
    async rpc(name,args){
      if(name==='counter_pending_checkouts')return {data:[],error:null};
      calls.push({name,args:copy(args)});
      if(name==='store_list_orders'){
        if(state.listFails)throw Error('network unavailable');
        return {data:copy(orders.filter(o=>args.p_filter==='all'||(args.p_filter==='paid'?o.status==='paid':o.status!=='paid'||['unfulfilled','ready_for_pickup'].includes(o.fulfilment_status)))),error:null};
      }
      assert.ok(['store_set_fulfilment','store_set_fulfilment_hold','store_cancel_order'].includes(name));
      const order=orders.find(o=>o.id===args.p_order_id);
      if(name==='store_cancel_order'){
        assert.equal(args.p_refunded,true,'Cancel is only sent after the refund is confirmed');
        assert.equal(order.fulfilment_hold,true,'Only held orders can be cancelled');
        assert.equal(order.fulfilment_hold_version,args.p_expected_hold_version);
        assert.ok(args.p_reason.trim().length>0);
        state.commits++;order.status='cancelled';order.fulfilment_hold=false;order.cancel_reason=args.p_reason;order.cancelled_by='steward@example.test';
        return {data:{order_id:order.id,status:'cancelled'},error:null};
      }
      if(name==='store_set_fulfilment_hold'){
        if(state.holdCycle){state.holdCycle=false;order.fulfilment_hold_version+=2;order.hold_reason='A newer hold from another steward';return {data:null,error:{message:'Order hold changed; refresh before updating'}};}
        if(!ledger.has(args.p_operation_id)){
          assert.equal(order.status,'paid');assert.ok(['unfulfilled','ready_for_pickup'].includes(order.fulfilment_status));
          assert.equal(order.fulfilment_status,args.p_expected_fulfilment);
          assert.equal(order.fulfilment_hold,args.p_expected_hold);assert.equal(order.fulfilment_hold_version,args.p_expected_hold_version);
          assert.notEqual(args.p_hold,args.p_expected_hold);assert.ok(args.p_reason.trim().length>0&&args.p_reason.length<=1000);
          ledger.set(args.p_operation_id,copy(args));state.commits++;
          order.fulfilment_hold=args.p_hold;order.fulfilment_hold_version++;
          order.hold_reason=args.p_hold?args.p_reason:null;
          order.held_by=args.p_hold?'steward@example.test':null;order.held_at=args.p_hold?'2026-12-13T00:00:00Z':null;
          order.fulfilment_hold_events.unshift({operation_id:args.p_operation_id,hold:args.p_hold,reason:args.p_reason,actor_email:'steward@example.test',created_at:'2026-12-13T00:00:00Z'});
        }else assert.deepEqual(copy(args),ledger.get(args.p_operation_id),'Hold retry must retain the original operation and payload');
        if(state.lostReplies-->0)throw Error('network response lost after commit');
        return {data:{order_id:order.id,fulfilment_hold:order.fulfilment_hold,fulfilment_hold_version:order.fulfilment_hold_version},error:null};
      }
      if(state.conflict){state.conflict=false;order.fulfilment_status='collected';return {data:null,error:{message:'Order changed; refresh before updating'}};}
      if(!ledger.has(args.p_operation_id)){
        assert.equal(order.status,'paid');assert.equal(order.fulfilment_status,args.p_expected);
        assert.equal(order.fulfilment_hold,false,'Held orders cannot be fulfilled');
        assert.ok(order.fulfilment==='shipping'?args.p_state==='dispatched':args.p_state!=='dispatched');
        ledger.set(args.p_operation_id,copy(args));state.commits++;
        order.fulfilment_status=args.p_state;order.tracking_reference=args.p_tracking;
      }else assert.deepEqual(copy(args),ledger.get(args.p_operation_id),'Retry must retain the original operation and payload');
      if(state.lostReplies-->0)throw Error('network response lost after commit');
      return {data:{order_id:order.id,fulfilment_status:order.fulfilment_status},error:null};
    },
    auth:{getSession:async()=>({data:{session:signedIn?{user:{id:'steward',email:'steward@example.test'}}:null}}),onAuthStateChange(){},signInWithOtp:async()=>({error:null})},
    channel(){const c={on(){return c},subscribe(){return c}};return c;}
  };
  const html=fs.readFileSync(path.join(root,'index.html'),'utf8')
    .replace(/<script src="https:\/\/cdn[^\"]*"><\/script>/,'')
    .replace('<script src="config.js"></script>','')
    .replace(/<script src="backend\.js(?:\?[^"\s]*)?"><\/script>/,'<script>'+fs.readFileSync(path.join(root,'backend.js'),'utf8')+'</script>');
  const dom=new JSDOM(html,{url:'https://counter.example.test/',runScripts:'dangerously',pretendToBeVisual:true,beforeParse(w){
    w.GS_CONFIG={SUPABASE_URL:'https://db.example.test',SUPABASE_ANON_KEY:'public',REQUIRE_SIGN_IN:true,
      STUDIOS:[{id:'hawthorn',name:'Auburn',addr:'140 Auburn Road'}]};
    w.supabase={createClient:()=>client};
  }});
  const d=dom.window.document;
  if(signedIn)await until(()=>d.getElementById('name'));
  else await until(()=>d.getElementById('gsGate'));
  return {dom,d,orders,calls,state};
}
async function openQueue(app){app.d.querySelector('[data-view="orders"]').click();await until(()=>app.d.querySelectorAll('[data-order]').length===3);}
function action(app,id,state){return app.d.querySelector(`[data-order="${id}"] [data-order-action="${state}"]`);}
function holdAction(app,id){return app.d.querySelector(`[data-order="${id}"] [data-order-hold]`);}
function reason(app,value){const field=app.d.getElementById('orderHoldReason');field.value=value;field.dispatchEvent(new app.dom.window.Event('input'));}
function submit(app){app.d.getElementById('storeFulfilmentForm').dispatchEvent(new app.dom.window.Event('submit',{bubbles:true,cancelable:true}));}

(async()=>{
  // A signed-out device cannot read the order queue or any delivery details.
  {
    const app=await boot({signedIn:false});app.d.querySelector('[data-view="orders"]').click();await tick();
    assert.equal(app.calls.length,0);assert.equal(app.d.body.textContent.includes('customer@example.test'),false);app.dom.window.close();
  }
  {
    const app=await boot();await openQueue(app);
    assert.match(app.d.querySelector(`[data-order="${shipping}"]`).textContent,/1 Example Road[\s\S]*3000/);
    assert.match(app.d.querySelector(`[data-order="${shipping}"]`).textContent,/\$45 AUD/);
    assert.equal(app.d.querySelector('.store-order img'),null,'Customer fields must be escaped');
    assert.equal(action(app,pending,'ready_for_pickup'),null,'Uncertain payments cannot be fulfilled');
    assert.match(app.d.querySelector(`[data-order="${pending}"]`).textContent,/Do not hand over/);
    action(app,pickup,'ready_for_pickup').click();
    assert.equal(app.state.commits,0,'Opening confirmation is not a mutation');
    app.d.getElementById('cancelOrderUpdate').click();assert.equal(app.state.commits,0);
    action(app,pickup,'ready_for_pickup').click();submit(app);
    await until(()=>action(app,pickup,'collected'));
    assert.equal(app.state.commits,1);assert.match(app.d.getElementById('storeOrdersStatus').textContent,/No customer email/);
    action(app,pickup,'collected').click();submit(app);
    await until(()=>!app.d.getElementById('storeFulfilmentForm')&&!app.d.querySelector(`[data-order="${pickup}"]`));
    assert.equal(app.state.commits,2);assert.ok(app.calls.every(c=>['store_list_orders','store_set_fulfilment'].includes(c.name)));
    app.dom.window.close();
  }
  // Mail status is an authorised, read-only projection, never proof of inbox delivery.
  {
    const app=await boot();
    app.orders[0].email_delivery=[{event_type:'customer_confirmation',state:'sent'},
      {event_type:'studio_alert',state:'pending',error_code:'quota'}];
    app.orders[1].email_delivery=[{event_type:'customer_confirmation',state:'review',error_code:'send_uncertain'},
      {event_type:'studio_alert',state:'review',error_code:'attempt_limit'}];
    await openQueue(app);
    const mail=id=>app.d.querySelector(`[data-order="${id}"] .store-order-email`);
    assert.match(mail(pickup).textContent,/Customer confirmation: Accepted by Gmail/);
    assert.match(mail(pickup).textContent,/Studio alert: Queued for retry/);
    assert.match(mail(pickup).textContent,/inbox delivery is not confirmed/);
    assert.match(mail(shipping).textContent,/Customer confirmation: Needs review — do not resend yet/);
    assert.match(mail(shipping).textContent,/Studio alert: Failed — needs review/);
    assert.equal(mail(pending),null,'An unpaid order does not imply expected confirmation mail');
    assert.equal(app.d.querySelector('.store-order-email button'),null,'No mail action is introduced');
    assert.ok(action(app,pickup,'ready_for_pickup'),'Mail review does not alter fulfilment controls');
    app.orders[0].email_delivery=[{event_type:'customer_confirmation',state:'leased'},
      {event_type:'studio_alert',state:'pending'}];
    app.d.getElementById('refreshStoreOrders').click();
    await until(()=>mail(pickup).textContent.includes('Sending — confirmation pending'));
    assert.match(mail(pickup).textContent,/Studio alert: Queued/);
    app.orders[0].email_delivery=[];
    app.orders[1].email_delivery=[{event_type:'customer_confirmation',state:'<img src=x onerror=alert(1)>',error_code:'private failure data'}];
    app.d.getElementById('refreshStoreOrders').click();
    await until(()=>mail(pickup).textContent.includes('Customer confirmation: Not recorded'));
    assert.match(mail(pickup).textContent,/Studio alert: Not recorded/);
    assert.match(mail(shipping).textContent,/Customer confirmation: Status unavailable/);
    assert.equal(mail(shipping).querySelector('img'),null);
    assert.equal(mail(shipping).textContent.includes('private failure data'),false);
    assert.equal(app.state.commits,0);
    assert.ok(app.calls.every(call=>call.name==='store_list_orders'),'Viewing and refreshing mail status does not mutate any order');
    app.dom.window.close();
  }
  // A deliberate hold blocks collection/postage without touching payment or stock.
  {
    const app=await boot();await openQueue(app);
    assert.equal(holdAction(app,pending),null,'Unpaid orders have no hold controls');
    holdAction(app,pickup).click();submit(app);
    assert.match(app.d.querySelector('#storeFulfilmentForm [role="alert"]').textContent,/Enter a reason/);
    assert.equal(app.state.commits,0);
    reason(app,'   ');submit(app);assert.equal(app.state.commits,0,'Whitespace is not a reason');
    reason(app,'x'.repeat(1001));submit(app);assert.equal(app.state.commits,0,'Overlong reasons are refused');
    reason(app,' <img src=x onerror=alert(1)> Customer requested cancellation ');submit(app);
    await until(()=>!app.d.getElementById('storeFulfilmentForm')&&app.d.querySelector(`[data-order="${pickup}"] [data-order-hold="resume"]`));
    const card=app.d.querySelector(`[data-order="${pickup}"]`);
    assert.match(card.textContent,/Fulfilment on hold/);assert.match(card.textContent,/Held by steward@example.test/);
    assert.equal(card.querySelector('img'),null,'Hold reasons are escaped');
    assert.equal(action(app,pickup,'ready_for_pickup'),null);
    assert.equal(app.orders[0].status,'paid');assert.equal(app.orders[0].fulfilment_status,'unfulfilled');
    assert.equal(app.orders[0].hold_reason,'<img src=x onerror=alert(1)> Customer requested cancellation');
    holdAction(app,pickup).click();submit(app);assert.equal(app.state.commits,1,'Resume also requires a reason');
    reason(app,'Customer confirmed the order; no refund made.');submit(app);
    await until(()=>action(app,pickup,'ready_for_pickup'));
    assert.equal(app.orders[0].fulfilment_hold_version,2);assert.equal(app.orders[0].fulfilment_hold_events.length,2);
    assert.equal(app.orders[0].hold_reason,null);assert.equal(app.state.commits,2);
    action(app,pickup,'ready_for_pickup').click();submit(app);await until(()=>action(app,pickup,'collected'));
    holdAction(app,pickup).click();reason(app,'Collection paused while customer decides.');submit(app);
    await until(()=>!app.d.getElementById('storeFulfilmentForm'));
    assert.equal(action(app,pickup,'collected'),null,'Ready-for-pickup orders may also be held');
    assert.ok(app.calls.every(c=>['store_list_orders','store_set_fulfilment','store_set_fulfilment_hold'].includes(c.name)),'No charge, refund, stock or mail request is sent');
    app.dom.window.close();
  }
  // Both lost replies preserve the hold operation/reason; reload reads server truth.
  {
    const app=await boot();await openQueue(app);holdAction(app,shipping).click();reason(app,'Awaiting Square refund confirmation.');
    app.state.lostReplies=2;submit(app);
    await until(()=>app.d.querySelector('#storeFulfilmentForm [role="alert"]'));
    assert.equal(app.state.commits,1);assert.equal(app.d.getElementById('orderHoldReason').disabled,true);
    assert.equal(app.d.getElementById('cancelOrderUpdate'),null);
    submit(app);await until(()=>!app.d.getElementById('storeFulfilmentForm'));
    const writes=app.calls.filter(c=>c.name==='store_set_fulfilment_hold');assert.equal(writes.length,3);
    assert.ok(writes.every(c=>JSON.stringify(c.args)===JSON.stringify(writes[0].args)));
    assert.equal(action(app,shipping,'dispatched'),null);assert.equal(app.state.commits,1);
    const savedOrders=copy(app.orders);app.dom.window.close();
    const reloaded=await boot({initialOrders:savedOrders});await openQueue(reloaded);
    assert.equal(action(reloaded,shipping,'dispatched'),null);assert.match(reloaded.d.querySelector(`[data-order="${shipping}"]`).textContent,/Awaiting Square refund confirmation/);
    assert.ok(Object.values(reloaded.dom.window.localStorage).every(value=>!String(value).includes('refund confirmation')),'Hold reasons are not persisted on the device');
    holdAction(reloaded,shipping).click();reason(reloaded,'Refund was not made; customer confirmed dispatch.');submit(reloaded);
    await until(()=>action(reloaded,shipping,'dispatched'));reloaded.dom.window.close();
  }
  // A stale resume cannot remove a newer hold after a hold/resume cycle.
  {
    const app=await boot();await openQueue(app);holdAction(app,pickup).click();reason(app,'Review cancellation.');submit(app);
    await until(()=>!app.d.getElementById('storeFulfilmentForm'));
    holdAction(app,pickup).click();reason(app,'Ready to resume.');app.state.holdCycle=true;submit(app);
    await until(()=>!app.d.getElementById('storeFulfilmentForm'));
    assert.equal(app.orders[0].fulfilment_hold,true);assert.equal(app.state.commits,1);
    assert.match(app.d.querySelector(`[data-order="${pickup}"]`).textContent,/A newer hold from another steward/);
    assert.equal(action(app,pickup,'ready_for_pickup'),null);
    holdAction(app,pickup).click();reason(app,'Unsaved old decision.');
    app.orders[0].fulfilment_hold_version++;app.d.getElementById('refreshStoreOrders').click();
    await until(()=>!app.d.getElementById('storeFulfilmentForm'));
    assert.match(app.d.getElementById('storeOrdersStatus').textContent,/order changed/);app.dom.window.close();
  }
  // An old backend response without the hold migration cannot expose unsafe actions.
  {
    const app=await boot();delete app.orders[0].fulfilment_hold_version;await openQueue(app);
    assert.equal(action(app,pickup,'ready_for_pickup'),null);assert.equal(holdAction(app,pickup),null);
    assert.match(app.d.querySelector(`[data-order="${pickup}"]`).textContent,/order system is updated/);
    app.dom.window.close();
  }
  // Both transport responses may disappear after a successful database commit.
  {
    const app=await boot();await openQueue(app);action(app,shipping,'dispatched').click();
    const input=app.d.getElementById('orderTracking');input.value='TRACK-EXAMPLE';input.dispatchEvent(new app.dom.window.Event('input'));
    app.state.lostReplies=2;submit(app);
    await until(()=>app.d.querySelector('#storeFulfilmentForm [role="alert"]'));
    assert.equal(app.state.commits,1);assert.equal(app.d.getElementById('orderTracking').disabled,true);
    assert.equal(app.d.getElementById('cancelOrderUpdate'),null);
    submit(app);await until(()=>!app.d.getElementById('storeFulfilmentForm'));
    const writes=app.calls.filter(c=>c.name==='store_set_fulfilment');
    assert.equal(writes.length,3);assert.ok(writes.every(c=>c.args.p_operation_id===writes[0].args.p_operation_id));
    assert.equal(writes[0].args.p_tracking,'TRACK-EXAMPLE');assert.equal(app.state.commits,1);
    assert.equal(app.dom.window.localStorage.getItem('store_orders'),null,'Delivery data is not persisted on the device');
    app.dom.window.close();
  }
  {
    const app=await boot();await openQueue(app);action(app,pickup,'ready_for_pickup').click();app.state.conflict=true;submit(app);
    await until(()=>!app.d.getElementById('storeFulfilmentForm')&&!app.d.querySelector(`[data-order="${pickup}"]`));
    assert.equal(app.state.commits,0,'Stale status must not overwrite another staff update');
    app.state.listFails=true;app.d.getElementById('refreshStoreOrders').click();
    await until(()=>app.d.getElementById('storeOrdersStatus').textContent.includes('could not be refreshed'));
    assert.equal(app.d.querySelector('[data-order-action]'),null,'A failed refresh must not expose stale fulfilment buttons');
    app.dom.window.close();
  }
  {
    // Cancel: only offered once held; needs a reason and the refund ticked.
    const app=await boot();await openQueue(app);
    const card=()=>app.d.querySelector(`[data-order="${pickup}"]`);
    assert.equal(card().querySelector('[data-order-cancel]'),null,'Cancel is not offered before the order is held');
    assert.match(card().textContent,/hold fulfilment first/);
    holdAction(app,pickup).click();reason(app,'test order');submit(app);
    await until(()=>card()&&card().querySelector('[data-order-cancel]'));
    const before=app.state.commits;
    card().querySelector('[data-order-cancel]').click();
    assert.match(app.d.getElementById('storeFulfilmentForm').textContent,/Refund \$25/);
    reason(app,'test order');submit(app);await tick();
    assert.equal(app.state.commits,before,'Not sent until the refund box is ticked');
    assert.match(app.d.getElementById('storeFulfilmentForm').textContent,/tick the box/);
    const box=app.d.getElementById('orderRefunded');box.checked=true;box.dispatchEvent(new app.dom.window.Event('change'));
    submit(app);
    await until(()=>app.d.getElementById('storeOrdersStatus').textContent.includes('Order cancelled'));
    assert.equal(app.state.commits,before+1);
    assert.equal(app.orders.find(o=>o.id===pickup).status,'cancelled');
    app.d.getElementById('storeOrderFilter').value='all';app.d.getElementById('storeOrderFilter').dispatchEvent(new app.dom.window.Event('change'));
    await until(()=>card()&&/Cancelled — do not hand over/.test(card().textContent));
    assert.equal(card().querySelector('[data-order-action],[data-order-hold],[data-order-cancel]'),null,'A cancelled order has no actions');
    await until(()=>!app.d.getElementById('storeOrdersStatus').textContent.includes('Refreshing'));for(let i=0;i<20;i++)await tick();
    app.dom.window.close();
  }
  console.log('PASS store orders: steward gate, paid-only fulfilment, escaped contacts/hold reasons, pickup/dispatch, audited hold/resume, required reasons, version conflicts, reload recovery, lost-reply retries and missing-migration protection.');
})().catch(error=>{console.error(error);process.exitCode=1;});
