// Transport fixture for existing UI tests. Real SQL invariants are exercised
// by atomic-inventory.test.js, including privileges and reservations.
module.exports = function atomicRpc(T, listeners) {
  const operations = new Map(), checkouts = new Map();
  return async function rpc(name, a) {
    if(name==='counter_pending_checkouts')return {data:[...checkouts.values()].filter(c=>['held','payment_pending'].includes(c.status)),error:null};
    if(name==='counter_get_checkout'){const c=checkouts.get(a.p_sale_id);return {data:c?{...c,sale:T.sales.find(s=>s.id===c.id)}:null,error:null};}
    if(name==='counter_prepare_checkout'){
      if(!checkouts.has(a.p_sale_id))checkouts.set(a.p_sale_id,{id:a.p_sale_id,status:'held',payload:structuredClone(a.p_sale),lines:structuredClone(a.p_sale.lines),method:null});
      return {data:structuredClone(checkouts.get(a.p_sale_id)),error:null};
    }
    if(name==='counter_start_payment'){const c=checkouts.get(a.p_sale_id);c.status='payment_pending';c.method=a.p_method;return {data:structuredClone(c),error:null};}
    if(name==='counter_cancel_checkout'){const c=checkouts.get(a.p_sale_id);c.status='cancelled';return {data:structuredClone(c),error:null};}
    const id = a.p_operation_id || a.p_sale_id, request = JSON.stringify([name,a]), old = operations.get(id);
    if (old) return old.request === request ? {data:structuredClone(old.data),error:null} : {data:null,error:{message:'Operation ID already used'}};
    try {
      let data;
      if (name === 'counter_record_sale') {
        const d = a.p_sale, effects=[];
        for (const l of d.lines) if(l.itemId) {
          const it=T.items.find(i=>i.id===l.itemId); if(!it) throw Error('Missing item');
          const qty=it.stock?.[d.studio];
          if(qty !== undefined) {if(qty<l.qty) throw Error('Not enough stock');it.stock[d.studio]-=l.qty;effects.push({itemId:it.id,qty:l.qty});}
        }
        data={id:a.p_sale_id,created_ms:d.createdAt,day:d.day,studio:d.studio,customer_name:d.customerName,phone:d.phone,email:d.email,lines:structuredClone(d.lines),item_count:d.itemCount,total:d.total,method:d.method,note:d.note,steward_id:d.stewardId,steward_email:d.stewardEmail,voided:false,stock_effects:effects};
        T.sales.push(data);if(checkouts.has(a.p_sale_id))checkouts.get(a.p_sale_id).status="committed";
      } else if(name === 'counter_set_sale_void') {
        data=T.sales.find(s=>s.id===a.p_sale_id); if(!data) throw Error('Missing sale');
        if(data.voided!==a.p_expected_voided) throw Error('Sale changed');
        for(const l of data.stock_effects||[]) T.items.find(i=>i.id===l.itemId).stock[data.studio]+=(a.p_voided?1:-1)*l.qty;
        data.voided=a.p_voided;
      } else if(name==='counter_adjust_stock'||name==='counter_stocktake') {
        const changes=name==='counter_stocktake'?a.p_counts:[{itemId:a.p_item_id,mode:a.p_mode,value:a.p_value,expected:a.p_expected}];
        data=changes.map(c=>{
          const it=T.items.find(i=>i.id===c.itemId),before=it.stock?.[a.p_studio]??null;
          if(c.mode==='count'&&before!==c.expected) throw Error('Stock changed');
          const after=c.mode==='delta'?before+c.value:c.value; if(after<0) throw Error('Not enough stock');
          return {itemId:it.id,name:it.name,before,after};
        });
        for(const c of data) {const it=T.items.find(i=>i.id===c.itemId); it.stock={...(it.stock||{}),[a.p_studio]:c.after};}
        const net=data.reduce((n,c)=>n+c.after-(c.before??0),0);
        T.movements.push({id,at_ms:Date.now(),studio:a.p_studio,type:name==='counter_stocktake'?'stocktake':a.p_mode==='delta'&&a.p_value>0?'received':'adjust',name:data[0].name,qty:net,before_qty:data[0].before,after_qty:data[0].after,net_units:net,changed:data.length,detail:data});
      } else throw Error('Unexpected RPC '+name);
      operations.set(id,{request,data:structuredClone(data)});
      for(const t of ['items','sales','movements']) listeners.forEach(l=>l(t));
      return {data:structuredClone(data),error:null};
    } catch(e) {return {data:null,error:{message:e.message}};}
  };
};
