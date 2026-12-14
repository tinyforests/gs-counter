const fs=require('node:fs'),path=require('node:path');
const {JSDOM,VirtualConsole}=require('jsdom');
const root=path.join(__dirname,'..');
const uuid=n=>`00000000-0000-4000-8000-${n.toString(16).padStart(12,'0')}`;
const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function until(check){for(let i=0;i<300;i++){if(check())return;await tick();}throw Error('Cost fixture did not reach expected state');}
const clone=value=>JSON.parse(JSON.stringify(value));
async function browser({role='admin',openMode=false,fullUI=false,costs=[],items=[],serverCap=500}={}){
  const state={role,session:{user:{id:uuid(90000),email:'admin@example.test'}},calls:[],channels:[],writes:[],hook:null,
    tables:{items:clone(items),item_costs:clone(costs),sales:[],visits:[],notes:[],customers:[],daily_history:[],movements:[],plant_online_orders:[],plant_cart_orders:[]}};
  const client={
    from(table){
      const call={table,op:'select',fields:'*',filters:[],orders:[],limit:1000,range:null,payload:null};
      const q={select(fields='*'){call.fields=fields;return q},order(key,options={}){call.orders.push({key,ascending:options.ascending!==false});return q},limit(n){call.limit=n;return q},range(a,b){call.range=[a,b];return q},
        upsert(row){call.op='upsert';call.payload=clone(row);return q},insert(row){call.op='insert';call.payload=clone(row);return q},update(row){call.op='update';call.payload=clone(row);return q},delete(){call.op='delete';return q},
        async maybeSingle(){const result=await run();return {...result,data:result.data?.[0]||null}},async single(){const result=await run();return {...result,data:result.data?.[0]||null}},then(resolve,reject){return run().then(resolve,reject)}};
      for(const op of ['eq','gt','gte','lt','lte'])q[op]=(key,value)=>{call.filters.push({op,key,value});return q};
      const matches=row=>call.filters.every(({op,key,value})=>op==='eq'?row[key]===value:op==='gt'?row[key]>value:op==='gte'?row[key]>=value:op==='lt'?row[key]<value:row[key]<=value);
      async function run(){
        state.calls.push(clone(call));
        if(table==='stewards')return {data:state.session&&state.role?[{email:state.session.user.email,name:'Test admin',role:state.role}]:[],error:null};
        if(table==='item_costs'&&(!state.session||state.role!=='admin'))return {data:call.op==='select'?[]:null,error:call.op==='select'?null:{code:'42501',message:'row-level security policy'}};
        if(!state.tables[table])return {data:null,error:{code:'42P01',message:'Table missing'}};
        if(call.op!=='select'){
          state.writes.push(clone(call));
          if(call.op==='upsert'){
            const existing=state.tables[table].find(row=>row.id===call.payload.id);
            if(existing)Object.assign(existing,call.payload);else state.tables[table].push(clone(call.payload));
          }else if(call.op==='update'){state.tables[table].filter(matches).forEach(row=>Object.assign(row,call.payload));}
          else if(call.op==='insert')state.tables[table].push(clone(call.payload));
          else throw Error('Unexpected delete');
        }
        let rows=state.tables[table].filter(matches);
        if(call.op==='upsert'||call.op==='insert')rows=rows.filter(row=>row.id===call.payload.id);
        rows.sort((a,b)=>{for(const {key,ascending} of call.orders){if(a[key]!==b[key])return (a[key]<b[key]?-1:1)*(ascending?1:-1)}return 0});
        const [start,end]=call.range||[0,call.limit-1];rows=rows.slice(start,Math.min(end+1,start+serverCap));
        const data=clone(rows.map(row=>call.fields==='*'?row:Object.fromEntries(call.fields.split(',').map(key=>[key,row[key]??null]))));
        return state.hook?state.hook(call,{data,error:null}):{data,error:null};
      }
      return q;
    },
    channel(name){const c={name,active:true,on(event,config,fn){c.table=config.table;c.fn=fn;return c},subscribe(){state.channels.push(c);return c},unsubscribe(){c.active=false}};return c},
    removeChannel(c){c.active=false;return Promise.resolve()},
    rpc(){return Promise.resolve({data:[],error:null})},
    auth:{getSession:async()=>({data:{session:state.session}}),onAuthStateChange(fn){state.auth=fn},signOut:async()=>{state.session=null;state.auth?.('SIGNED_OUT',null);return {error:null}}},
  };
  const source=fs.readFileSync(path.join(root,'backend.js'),'utf8');
  let html=fullUI?fs.readFileSync(path.join(root,'index.html'),'utf8').replace(/<script src="[^"]+"><\/script>/g,''):'<body></body>';
  const vc=new VirtualConsole();const errors=[];vc.on('jsdomError',e=>{if(!/navigation/.test(e.message))errors.push(e)});
  const dom=new JSDOM(html,{runScripts:fullUI?'dangerously':'outside-only',url:'https://counter.example.test',pretendToBeVisual:true,virtualConsole:vc,beforeParse(w){
    w.GS_CONFIG={SUPABASE_URL:'https://example.supabase.co',SUPABASE_ANON_KEY:'public-test-key',REQUIRE_SIGN_IN:!openMode,STUDIOS:[{id:'hawthorn',name:'Auburn'}]};
    w.supabase={createClient:()=>client};w.confirm=()=>true;
    if(fullUI){w.eval(source);w.eval(fs.readFileSync(path.join(root,'reports.js'),'utf8'));}
  }});
  const w=dom.window;if(!fullUI)w.eval(source);
  const db=await w.claude.use('db'),user=await w.claude.use('user');
  const b={dom,w,d:w.document,state,client,db,user,errors};
  b.emit=async table=>{await Promise.all(state.channels.filter(c=>c.active&&c.table===table).map(c=>c.fn()));await tick()};
  b.auth=async event=>{state.auth?.(event,state.session);await new Promise(r=>setTimeout(r,5));await tick()};
  return b;
}
module.exports={browser,uuid,tick,until,clone};
