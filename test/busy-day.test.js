const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {test}=require('node:test');
const {JSDOM}=require('jsdom');
const source=fs.readFileSync(path.join(__dirname,'../backend.js'),'utf8');
// Daylight saving ends today in Melbourne, so midnight was 24.5 hours ago.
const midnight=Date.parse('2026-04-04T13:00:00Z'),now=Date.parse('2026-04-05T13:30:00Z');
const uuid=n=>'00000000-0000-4000-8000-'+n.toString(16).padStart(12,'0');
const field=table=>table==='sales'?'created_ms':'at_ms';
function records(table,count){
  return Array.from({length:count},(_,i)=>({
    id:uuid(i),[field(table)]:i===0?midnight-1:midnight+Math.floor(i/700),
    day:i===0?'2026-04-04':'2026-04-05',studio:'hawthorn'
  }));
}
async function fixture(t,table,rows){
  const calls=[],snapshots=[],errors=[];
  const state={rows,calls,snapshots,errors};
  const client={
    from(name){
      assert.equal(name,table);
      const call={orders:[]},key=field(table);
      const query={
        select(value){assert.equal(value,'*');return query},
        order(column,{ascending}){assert.equal(ascending,false);call.orders.push(column);return query},
        limit(limit){call.limit=limit;return query},
        or(filter){call.cursor=filter;return query},
        gte(column,value){assert.equal(column,'created_ms');assert.equal(value,midnight);call.start=value;return query},
        eq(column,value){assert.equal(column,'day');assert.equal(value,'2026-04-05');call.day=value;return query},
        then(resolve,reject){
          return Promise.resolve().then(async()=>{
            calls.push(call);
            assert.deepEqual(call.orders,[key,'id']);
            assert.equal(call.limit,table==='sales'?500:2000);
            let batch=state.rows.slice().sort((a,b)=>b[key]-a[key]||b.id.localeCompare(a.id));
            if(call.cursor){
              const [left,right]=call.cursor.split(',and(');
              const ms=Number(left.split('.')[2]),last=right.split('id.lt.')[1].slice(0,-1);
              assert.equal(call.cursor,key+'.lt.'+ms+',and('+key+'.eq.'+ms+',id.lt.'+last+')');
              batch=batch.filter(r=>(call.day?r.day===call.day:r[key]>=call.start) &&
                (r[key]<ms || (r[key]===ms && r.id<last)));
            }
            const data=batch.slice(0,Math.min(call.limit,1000));
            return state.respond?.(call,data) ?? {data,error:null};
          }).then(resolve,reject);
        }
      };
      return query;
    },
    channel(){return {on(){return this},subscribe(){}}}
  };
  const dom=new JSDOM('<body></body>',{runScripts:'outside-only',url:'https://counter.example.test/'});
  t.after(()=>dom.window.close());
  const w=dom.window;
  w.Date.now=()=>now;
  w.GS_CONFIG={SUPABASE_URL:'https://example.supabase.co',SUPABASE_ANON_KEY:'public',REQUIRE_SIGN_IN:false};
  w.supabase={createClient:()=>client};
  w.eval(source);
  const db=await w.claude.use('db'),collection=db.collection(table);
  await new Promise((resolve,reject)=>collection.onSnapshot(snapshot=>{
    snapshots.push(Array.from(snapshot.docs,doc=>doc.id));resolve();
  },error=>{errors.push(error);reject(error)}));
  return Object.assign(state,{refresh:()=>collection.refresh()});
}

for(const table of ['sales','visits']){
  test(table+' keeps the normal window on quiet days, even when the history is full',async t=>{
    const b=await fixture(t,table,records(table,5));
    assert.equal(b.calls.length,1);
    b.rows=records(table,2100).map(row=>({...row,[field(table)]:midnight-1,day:'2026-04-04'}));
    await b.refresh();assert.equal(b.calls.length,2);
    assert.equal(b.snapshots[1].length,table==='sales'?500:1000);
  });
  test(table+' includes all of a busy Melbourne day once, including timestamp ties across pages',async t=>{
    const rows=records(table,2512),b=await fixture(t,table,rows);
    assert.deepEqual(b.snapshots,[rows.slice(1).reverse().map(row=>row.id)]);
    assert.equal(b.calls.length,table==='sales'?6:3);
    assert.equal(b.errors.length,0);
  });
}

test('failed and duplicate pages preserve the previous complete snapshot',async t=>{
  const b=await fixture(t,'sales',records('sales',10));
  b.rows=records('sales',620);
  b.respond=call=>call.cursor?{data:null,error:new Error('offline')}:null;
  await b.refresh();
  b.respond=call=>call.cursor?{data:[b.rows[619]],error:null}:null;
  await b.refresh();
  assert.equal(b.snapshots.length,1);assert.equal(b.errors.length,2);
  b.respond=null;await b.refresh();assert.equal(b.snapshots[1].length,619);
});

test('a late second page cannot replace a newer snapshot',async t=>{
  const b=await fixture(t,'visits',records('visits',5));
  b.rows=records('visits',2101);
  let release,started;
  const pending=new Promise(resolve=>{started=resolve});
  b.respond=(call,data)=>call.cursor?new Promise(resolve=>{release=()=>resolve({data,error:null});started()}):null;
  const earlier=b.refresh();await pending;
  b.rows=records('visits',6);b.respond=null;
  await b.refresh();release();await earlier;
  assert.deepEqual(b.snapshots.map(s=>s.length),[5,6]);assert.equal(b.errors.length,0);
  assert.equal(b.calls.length,4);
});
