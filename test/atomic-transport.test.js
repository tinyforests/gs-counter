const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');
(async()=>{
 let calls=0, committed=0, refreshFails=true, warnings=0;
 const client={
  from(table){const q={select(){return q},eq(){return q},order(){return q},range(){return q},limit(){return q},
   maybeSingle:async()=>({data:{name:'Example',role:'steward'}}),
   then(resolve,reject){return (refreshFails?Promise.reject(Error('network refresh failed')):Promise.resolve({data:[],error:null})).then(resolve,reject)}
  };return q},
  async rpc(){calls++;committed++;return {data:[{itemId:'item',before:1,after:3}],error:null}},
  auth:{getSession:async()=>({data:{session:{user:{id:'steward',email:'steward@example.test'}}}}),onAuthStateChange(){}},
  channel(){const c={on(){return c},subscribe(){return c}};return c}
 };
 const dom=new JSDOM('<!doctype html><body></body>',{runScripts:'outside-only',url:'https://counter.example.test/'});
 const w=dom.window;
 w.GS_CONFIG={SUPABASE_URL:'https://db.example.test',SUPABASE_ANON_KEY:'public',REQUIRE_SIGN_IN:true};w.supabase={createClient:()=>client};
 w.addEventListener('gs-cache-stale',()=>warnings++);
 w.eval(fs.readFileSync(require('node:path').join(__dirname,'../backend.js'),'utf8'));
 const db=await w.claude.use('db');
 const changed=await db.adjustStock('same-operation','item','hawthorn','delta',2,null,'received');
 assert.equal(changed[0].after,3);assert.equal(calls,1);assert.equal(committed,1);
 await new Promise(r=>setTimeout(r,10));assert.equal(warnings,1,'Committed result returns with stale-cache warning');
 // Both mutation responses can be lost after one server commit. The next
 // user action must reuse the persisted operation, even after counts refresh.
 refreshFails=false;
 let lost=2, realCommits=0; const ledger=new Map(), seen=[];
 client.rpc=async(name,args)=>{
   seen.push(args.p_operation_id);
   if(!ledger.has(args.p_operation_id)){realCommits++;ledger.set(args.p_operation_id,[{itemId:args.p_item_id,before:1,after:3}]);}
   if(lost-->0)throw new w.DOMException("The operation was aborted","AbortError");
   return {data:ledger.get(args.p_operation_id),error:null};
 };
 await assert.rejects(()=>db.adjustStock('original','item','hawthorn','delta',2,1,'received'));
 const replay=await db.adjustStock('new-click','item','hawthorn','delta',2,3,'received');
 assert.equal(replay[0].after,3);assert.equal(realCommits,1);assert.deepEqual(seen,['original','original','original']);
 // A page reload also retries an unknown opening count using its original
 // null expected count, rather than turning it into a fresh receiving delta.
 lost=2;
 await assert.rejects(()=>db.adjustStock('opening','unknown','hawthorn','count',3,null,'opening'));
 const saved=w.localStorage.getItem('gs-pending-stock-operations-v1');
 const dom2=new JSDOM('<body></body>',{runScripts:'outside-only',url:'https://counter.example.test/'}),w2=dom2.window;
 w2.GS_CONFIG=w.GS_CONFIG;w2.supabase={createClient:()=>client};w2.localStorage.setItem('gs-pending-stock-operations-v1',saved);
 w2.eval(fs.readFileSync(require('node:path').join(__dirname,'../backend.js'),'utf8'));
 const db2=await w2.claude.use('db');await db2.reconcileStockChanges();
 assert.equal(realCommits,2,'One delta and one opening count, despite response losses and reload');
 assert.equal(w2.localStorage.getItem('gs-pending-stock-operations-v1'),'{}');
 dom2.window.close();
 dom.window.close();

 // Model the SDK's resolved HTTP-error response and PromiseLike .retry(false),
 // rather than only a rejected Promise. Every status may follow a committed RPC.
 async function browser(saved){
   const d=new JSDOM('<body></body>',{runScripts:'outside-only',url:'https://counter.example.test/'});
   d.window.GS_CONFIG=w.GS_CONFIG;d.window.supabase={createClient:()=>client};
   if(saved)d.window.localStorage.setItem('gs-pending-stock-operations-v1',saved);
   d.window.eval(fs.readFileSync(require('node:path').join(__dirname,'../backend.js'),'utf8'));
   return {dom:d,db:await d.window.claude.use('db'),saved:()=>d.window.localStorage.getItem('gs-pending-stock-operations-v1')};
 }
 for(const status of [500,502,503,504,408,0,200]) {
   const id='http-'+status,item='item-'+status,seenIds=[],commits=new Map();let mode='ambiguous',stock=1;
   client.rpc=(name,args)=>({
     retry(enabled){assert.equal(enabled,false,'Application must observe each retry result');this.explicitRetry=true;return this;},
     then(resolve,reject){
       assert.equal(this.explicitRetry,true);seenIds.push(args.p_operation_id);
       if(mode==='denied')return Promise.resolve({data:null,error:{message:'Permission denied'},status:403}).then(resolve,reject);
       if(!commits.has(args.p_operation_id)){const before=stock;stock+=args.p_value;commits.set(args.p_operation_id,{before,after:stock});}
       return Promise.resolve(mode==='ambiguous'
         ? {data:null,error:{message:status===502?'Permission denied by upstream gateway':'Upstream confirmation missing'},status}
         : {data:[{itemId:item,...commits.get(args.p_operation_id)}],error:null,status:200}).then(resolve,reject);
     }
   });
   const first=await browser();
   await assert.rejects(()=>first.db.adjustStock(id,item,'hawthorn','delta',2,1,'received'),e=>e.code==='unavailable');
   assert.equal(commits.size,1);assert.equal(seenIds.length,2,'Exactly two visible attempts');
   const saved=first.saved();assert.equal(JSON.parse(saved)[item].args.p_operation_id,id);first.dom.window.close();
   // A later sign-in/permission problem does not erase the earlier uncertainty.
   mode='denied';const reload=await browser(saved);
   await assert.rejects(()=>reload.db.reconcileStockChanges(),e=>e.code==='unavailable');
   assert.equal(JSON.parse(reload.saved())[item].args.p_operation_id,id);
   const before=seenIds.length;
   await assert.rejects(()=>reload.db.adjustStock('changed-delta',item,'hawthorn','delta',3,3,'received'));
   assert.equal(seenIds.length,before,'A different delta cannot bypass the pending operation');
   mode='success';
   const replay=await reload.db.adjustStock('new-click',item,'hawthorn','delta',2,3,'received');
   assert.equal(replay[0].after,3);assert.equal(stock,3);assert.equal(commits.size,1,'Reload/auth denial never creates a second stock delta');
   assert.ok(seenIds.every(seenId=>seenId===id));assert.equal(reload.saved(),'{}');reload.dom.window.close();
 }
 // Auth denial on the automatic second attempt must also retain a newly saved
 // operation, before a reload has had a chance to make it an existing entry.
 let sequence=0;const mixedIds=[];
 client.rpc=async(name,args)=>{mixedIds.push(args.p_operation_id);return {data:null,error:{message:sequence++===0?'Missing upstream confirmation':'Permission denied'},status:sequence===1?503:401};};
 const mixed=await browser();
 await assert.rejects(()=>mixed.db.adjustStock('mixed','mixed-item','hawthorn','delta',2,null,'received'),e=>e.code==='unavailable');
 assert.deepEqual(mixedIds,['mixed','mixed']);assert.equal(JSON.parse(mixed.saved())['mixed-item'].args.p_operation_id,'mixed');mixed.dom.window.close();
 // A definite first response still fails normally, without retaining a new ID.
 for(const status of [400,401,403]){
   client.rpc=async()=>({data:null,error:{message:status===400?'Not enough stock':'Permission denied'},status});
   const fresh=await browser();
   await assert.rejects(()=>fresh.db.adjustStock('denied','fresh','hawthorn','delta',2,null,'received'),e=>e.code!=='unavailable');
   assert.equal(fresh.saved(),'{}');fresh.dom.window.close();
 }
 console.log('PASS atomic transport: postcommit refresh failure, lost replies, HTTP5xx/408/0/malformed2xx, reload and later auth denial preserve one operation; definite first rejections clear safely.');
})().catch(e=>{console.error(e);process.exitCode=1;});
