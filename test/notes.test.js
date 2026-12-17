const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM, VirtualConsole} = require('jsdom');
const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const html = read('index.html').replace(/<script src="([^"]+)"><\/script>/g, (_,url) => {
  const file = url.split('?')[0];
  return ['backend.js','reports.js'].includes(file) ? '<script>'+read(file)+'</script>' : '';
});
const now = Date.parse('2026-12-18T02:00:00Z');
const id = '00000000-0000-4000-8000-000000000001';
const settle = () => new Promise(resolve => setImmediate(resolve));

// Real app, adapter, report cache and subscriptions. Only Supabase is simulated.
async function fixture(t, options={}) {
  const row = {id, at_ms:now, studio:'hawthorn', day:'2026-12-18', kind:'request',
    body:'Find a book', steward_email:null, done:false, ...options.row};
  const events = {}, writes = [], errors = [];
  let reportReads = 0;
  const client = {
    auth:{getSession:async()=>({data:{session:{user:{id,email:'staff@example.test'}}}}),onAuthStateChange(){}},
    channel(){
      return {on(_,filter,cb){events[filter.table]=cb;return this},subscribe(){}};
    },
    rpc:async()=>({data:[]}),
    from(table){
      const filters = {};
      let fields, patch, next;
      return {
        select(s){fields=s;return this},eq(k,v){filters[k]=v;return this},
        order(){return this},limit(){return this},range(){return this},lt(){return this},
        gte(){return this},lte(){return this},gt(){next=true;return this},
        maybeSingle:async()=>({data:{role:'steward'}}),
        update(change){patch={...change};return this},
        async single(){
          writes.push({table,fields,filters,patch});
          if (options.write) return options.write(row,patch);
          if (row.id!==filters.id || row.done!==filters.done) return {data:null,error:{code:'PGRST116'}};
          row.done=patch.done;
          return {data:{id,done:row.done}};
        },
        then(resolve){
          if(table==='notes' && fields!=='*' && !next) reportReads++;
          if(table==='notes' && options.offline) return resolve({error:{message:'Read failed'}});
          resolve({data:table==='notes' && !next ? [{...row}] : []});
        }
      };
    }
  };
  const console = new VirtualConsole();
  console.on('jsdomError',err=>errors.push(err));
  const dom = new JSDOM(html,{url:'https://counter.example.test',runScripts:'dangerously',virtualConsole:console,
    beforeParse(w){
      w.Date.now=()=>now;
      w.GS_CONFIG={SUPABASE_URL:'https://example.test',SUPABASE_ANON_KEY:'public',REQUIRE_SIGN_IN:true,
        STUDIOS:[{id:'hawthorn',name:'Auburn'}]};
      w.supabase={createClient:()=>client};
    }});
  t.after(()=>{dom.window.close();assert.deepEqual(errors,[])});
  const d=dom.window.document, q=s=>d.querySelector(s), buttons=()=>[...d.querySelectorAll('[data-done]')];
  await settle();
  return {q,d,buttons,row,writes,refresh:()=>events.notes(),reportReads:()=>reportReads};
}

test('Mark done and Reopen update both views and Reports without replacing an unsaved draft',async t=>{
  const {q,d,buttons,row,writes,refresh,reportReads}=await fixture(t);
  q('[data-view="reports"]').click();await settle();
  assert.match(q('[data-report-notes]').textContent,/Request · Open/);
  q('[data-view="sale"]').click();q('#goNote').click();
  q('[data-kind="request"]').click();
  const input=q('#noteBody');
  input.focus();input.value='Draft request';input.dispatchEvent(new d.defaultView.Event('input'));
  input.setSelectionRange(2,5);
  const [first,second]=buttons();
  first.click();second.click();
  assert.ok(buttons().length===2 && buttons().every(b=>b.disabled && b.textContent==='Saving…'));
  await settle();
  assert.deepEqual(writes,[{table:'notes',fields:'id,done',filters:{id,done:false},patch:{done:true}}]);
  assert.equal(row.done,true);assert.deepEqual(buttons().map(b=>b.textContent),['Reopen']);
  assert.doesNotMatch(q('#noteLists').textContent,/Open requests/);
  assert.equal(q('#noteBody'),input);assert.equal(d.activeElement,input);
  assert.equal(input.value,'Draft request');assert.equal(input.selectionStart,2);assert.equal(input.selectionEnd,5);
  assert.equal(q('[data-kind="request"]').getAttribute('aria-pressed'),'true');
  q('#back').click();assert.equal(q('#goNote').textContent,'Add a note');
  q('[data-view="reports"]').click();await settle();
  assert.equal(reportReads(),2);assert.match(q('[data-report-notes]').textContent,/Request · Done/);
  q('[data-view="sale"]').click();q('#goNote').click();
  buttons()[0].click();await settle();
  assert.equal(row.done,false);assert.equal(writes[1].filters.done,true);assert.equal(buttons().length,2);
  row.done=true;await refresh();
  assert.deepEqual(buttons().map(b=>b.textContent),['Reopen']);
  assert.equal(q('#noteBody').value,'Draft request');
});

test('older requests can be reopened and a late save cannot navigate away from the current screen',async t=>{
  let release;
  const {q,buttons,writes}=await fixture(t,{row:{day:'2026-12-17'},write:(row,patch)=>new Promise(resolve=>{
    release=()=>{row.done=patch.done;resolve({data:{id,done:row.done}})};
  })});
  q('#goNote').click();const [first]=buttons();
  first.click();buttons()[0].click();assert.equal(writes.length,1);
  q('#back').click();const name=q('#name');release();await settle();
  assert.equal(q('#name'),name);assert.equal(q('#goNote').textContent,'Add a note');
  q('#goNote').click();q('#noteLists details').open=true;
  assert.equal(buttons()[0].textContent,'Reopen');
  buttons()[0].click();release();await settle();
  assert.equal(buttons()[0].textContent,'Mark done');assert.equal(q('#noteLists details'),null);
});

test('silent denial or malformed responses do not show a false success and allow retry',async t=>{
  for(const result of [{data:null,error:null},{error:{message:'Permission denied'}},{data:{id,done:false}},{data:{id:'other',done:true}}]){
    const {q,buttons}=await fixture(t,{row:{kind:'note'},write:async()=>result});
    q('#goNote').click();buttons()[0].click();await settle();
    assert.match(q('#toast').textContent,/Couldn't confirm/);
    assert.equal(buttons()[0].textContent,'Mark done');assert.equal(buttons()[0].disabled,false);
  }
});

test('a newer remote status wins over a delayed acknowledgement even if reconciliation fails',async t=>{
  let resolve;
  const options={write:()=>new Promise(r=>{resolve=r})};
  const {q,buttons,row,refresh}=await fixture(t,options);
  q('#goNote').click();buttons()[0].click();
  row.done=true;await refresh();row.done=false;await refresh();
  options.offline=true;resolve({data:{id,done:true}});await settle();
  assert.equal(buttons()[0].textContent,'Mark done');
  assert.doesNotMatch(q('#toast').textContent,/Marked done/);
});

test('a confirmed write remains visible if the follow-up read fails',async t=>{
  const options={};
  const {q,buttons}=await fixture(t,options);
  q('#goNote').click();options.offline=true;
  buttons()[0].click();await settle();
  assert.equal(buttons()[0].textContent,'Reopen');
});
