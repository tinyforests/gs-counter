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
 dom.window.close();console.log('PASS atomic transport: postcommit refresh failure, both responses lost, same delta replay and page-reload opening-count recovery.');
})().catch(e=>{console.error(e);process.exitCode=1;});
