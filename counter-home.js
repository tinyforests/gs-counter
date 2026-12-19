/* Melbourne studio briefing. Counts recorded sale value, not cash collected. */
(function(root){
  'use strict';
  const dateParts=new Intl.DateTimeFormat('en-AU',{timeZone:'Australia/Melbourne',year:'numeric',month:'2-digit',day:'2-digit'});
  function day(at=Date.now()){const p=Object.fromEntries(dateParts.formatToParts(at).map(v=>[v.type,v.value]));return p.year+'-'+p.month+'-'+p.day}
  function shift(value,days){const d=new Date(value+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+days);return d.toISOString().slice(0,10)}
  const methods=new Set(['cash','card','square','invoice','transfer','stripe']);
  const validSale=s=>s&&!s.voided&&methods.has(s.method)&&Number.isFinite(s.total);
  function summary(data,studio,today){
    if(!data||!Array.isArray(data.sales)||!Array.isArray(data.visits)||!Array.isArray(data.notes))throw Error('Incomplete briefing');
    const previous=shift(today,-7), yesterday=shift(today,-1);
    const sales=data.sales.filter(s=>s.studio===studio&&validSale(s));
    const current=sales.filter(s=>s.day===today),baseline=sales.filter(s=>s.day===previous);
    const amount=rows=>rows.reduce((sum,s)=>sum+Math.round(s.total*100),0);
    const last=amount(baseline),recorded=amount(current),target=last>0?Math.round(last*1.1):null;
    const manual=data.visits.filter(v=>v.studio===studio&&v.day===today).length;
    const automatic=current.filter(s=>Number(s.createdAt)>=Date.parse('2026-12-17T12:25:00+11:00')).length;
    return {today,previous,yesterday,recorded,last,target,sales:current.length,visitors:manual+automatic,
      invoices:current.filter(s=>s.method==='invoice').length,notes:data.notes.filter(n=>n.studio===studio&&n.day===yesterday)};
  }
  function followups(notes,studio,today){
    const y=shift(today,-1);
    return notes.filter(n=>n.studio===studio&&!n.done&&(n.kind==='request'||n.day===y)).sort((a,b)=>(a.kind==='request'?0:1)-(b.kind==='request'?0:1)||Number(b.at)-Number(a.at));
  }
  const api={day,shift,summary,followups};if(typeof module==='object'&&module.exports)module.exports=api;else root.GSHome=api;
})(typeof window!=='undefined'?window:globalThis);
