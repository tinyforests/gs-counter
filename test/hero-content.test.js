// Real Counter and Supabase adapter. Only the network, stored rows and image
// conversion are fixtures. The test never contacts a service.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {JSDOM,VirtualConsole}=require('jsdom');
const {randomUUID}=require('node:crypto');
const read=file=>fs.readFileSync(path.join(__dirname,'..',file),'utf8');
const markup=read('index.html').replace(/<script src="([^"]+)"><\/script>/g,(_,src)=>{
  const file=src.split('?')[0];
  return ['backend.js','product-photos.js'].includes(file)?'<script>'+read(file)+'</script>':'';
});
const names=['objects','books','tools'];
const keys=['eyebrow','title','emphasis','description','button_label','footnote','background','foreground'];
const defaults=[
  ['The Heirloom collection','Objects','with a past.','#fff0dc'],
  ['The garden library','Books to','get lost in.','#d2dfc4'],
  ['From the potting bench','Tools to','put to work.','#e7b79e'],
].map(([eyebrow,title,emphasis,background],i)=>({
  category:names[i],revision:0,eyebrow,title,emphasis,description:'A tour of our garden.',
  button_label:'Shop '+names[i],footnote:'Selected by Tyson & Natasha',background,foreground:'#3d4535',
}));
const values=row=>Object.fromEntries(keys.map(key=>[key,row[key]]));
const invalid=e=>e.code==='invalid_argument';
const unavailable=e=>e.code==='unavailable';

async function fixture(role='steward'){
  const calls=[],errors=[],rows=structuredClone(defaults),controls={};
  const api={
    auth:{getSession:async()=>({data:{session:{user:{id:'staff',email:'test@example.invalid'}}}}),onAuthStateChange(){}},
    from(){
      return {
        select(){return this},order(){return this},range(){return this},limit(){return this},eq(){return this},
        maybeSingle:async()=>({data:{role,name:'Team'}}),then(resolve){resolve({data:[]})},
      };
    },
    channel(){return {on(){return this},subscribe(){}}},
    async rpc(name,args){
      if(name==='counter_pending_checkouts')return {data:[]};
      calls.push({name,args:structuredClone(args)});
      if(name==='store_get_hero_photos')return {data:names.map(category=>({
        category,category_id:randomUUID(),eligible:true,published:true,image_url:null,
      }))};
      if(name==='shop_hero_content'){
        const data=structuredClone(rows).reverse();
        return {data:controls.read?controls.read(data):data};
      }
      if(name!=='store_publish_hero_content')throw Error('Unexpected RPC');
      const row=rows.find(r=>r.category===args.p_category);
      if(controls.publish)return controls.publish(row,args);
      const same=keys.every(key=>row[key]===args.p_content[key]);
      if(!same && args.p_expected_revision===row.revision){
        Object.assign(row,args.p_content);row.revision++;
      }else if(!same || ![row.revision,row.revision-1].includes(args.p_expected_revision)){
        return {error:{message:'HERO_CONTENT_CONFLICT',code:'40001'},status:409};
      }
      if(controls.lost>0){controls.lost--;throw Error('Network reply lost after commit')}
      return {data:[structuredClone(row)]};
    },
  };
  const virtualConsole=new VirtualConsole();virtualConsole.on('jsdomError',e=>errors.push(e));
  const dom=new JSDOM(markup,{
    url:'https://counter.example.test/',runScripts:'dangerously',pretendToBeVisual:true,virtualConsole,
    beforeParse(w){
      w.GS_CONFIG={SUPABASE_URL:'https://counter-test.supabase.co',SUPABASE_ANON_KEY:'test',REQUIRE_SIGN_IN:true,STUDIOS:[{id:'hawthorn',name:'Auburn'}]};
      w.supabase={createClient:()=>api};
      w.URL.createObjectURL=()=>'blob:'+randomUUID();w.URL.revokeObjectURL=()=>{};
    },
  });
  const w=dom.window,d=w.document,q=selector=>d.querySelector(selector);
  const settle=async()=>{await new Promise(resolve=>setImmediate(resolve));if(errors.length)throw errors[0]};
  const click=node=>{assert(node,'Missing control');assert(!node.disabled,'Control disabled: '+node.textContent);node.click()};
  const change=(node,value)=>{node.value=value;node.dispatchEvent(new w.Event('input',{bubbles:true}))};
  function editor(category){
    const field=(attr,key)=>q('[data-hero-content="'+category+'"] [data-'+attr+'="'+key+'"]');
    const find=selector=>q('[data-hero-content="'+category+'"] '+selector);
    const action=key=>field('content-action',key);
    return {
      find,action,field:key=>field('content-field',key),preview:key=>field('preview',key),picker:key=>field('colour-picker',key),
      type:(key,value)=>change(field('content-field',key),value),
      press:async key=>{click(action(key));await settle()},
      status:()=>find('[data-content-status]').textContent,
    };
  }
  await settle();
  w.GSProductPhotos.resizeImage=async()=>({blob:new w.Blob(['jpeg'],{type:'image/jpeg'})});
  const db=await w.claude.use('db');
  click(q('[data-view=stock]'));click(q('[data-stock-filter=homepage]'));await settle();
  return {
    w,d,q,db,rows,controls,calls,editor,click,change,settle,
    reads:()=>calls.filter(c=>c.name==='shop_hero_content'),
    writes:()=>calls.filter(c=>c.name==='store_publish_hero_content'),
    close:()=>dom.window.close(),
  };
}
(async()=>{
  {
    const b=await fixture();
    try{
      const books=b.editor('books'),tools=b.editor('tools');
      assert.equal(b.reads().length,0);assert.equal(b.writes().length,0);
      assert.equal(books.action('edit').getAttribute('aria-expanded'),'false');
      const photo=b.q('[data-hero-photo=books]'),input=photo.querySelector('input[type=file]:not([capture])');
      Object.defineProperty(input,'files',{value:[new b.w.File(['source'],'image.jpg',{type:'image/jpeg'})]});
      input.dispatchEvent(new b.w.Event('change'));await b.settle();
      const draftUrl=photo.querySelector('figure+figure img').src;
      await books.press('edit');await tools.press('edit');
      assert.deepEqual(b.reads(),[{name:'shop_hero_content',args:{}}]);
      assert.equal(books.field('title').value,'Books to');assert.equal(tools.field('title').value,'Tools to');
      assert.equal(books.preview('emphasis').tagName,'EM');
      assert.equal(books.preview('footnote').textContent,'Selected by Tyson & Natasha');
      assert(books.action('publish').disabled);
      const preview=books.find('.hero-preview'),button=books.preview('button_label');
      assert.equal(preview.style.backgroundColor,'rgb(210, 223, 196)');
      assert.equal(button.style.color,preview.style.backgroundColor);assert.equal(button.style.backgroundColor,preview.style.color);
      for(const key of ['eyebrow','emphasis','description','footnote']){
        books.type(key,'');assert(books.preview(key).hidden,key);
      }
      books.type('title','<img src=x onerror=alert()>');assert(books.action('publish').disabled);
      assert.equal(preview.querySelector('img'),null);assert.match(books.preview('title').textContent,/<img/);
      books.type('title','   ');assert(books.action('publish').disabled);
      books.type('title','Read & discover');books.type('button_label',' ');assert(books.action('publish').disabled);
      books.type('button_label','See books');books.type('description','Two\nlines');assert(books.action('publish').disabled);
      books.type('description','');books.type('foreground','#123');assert(books.action('publish').disabled);
      b.change(books.picker('background'),'#ffffff');assert.equal(books.field('background').value,'#ffffff');
      books.type('foreground','#777777');assert(books.action('publish').disabled);
      assert.match(books.find('[data-contrast]').textContent,/Too low/);
      books.type('foreground','#767676');assert(!books.action('publish').disabled);
      books.type('background','#111111');books.type('foreground','#111111');await books.press('contrast');
      assert.notEqual(books.picker('foreground').value,'#111111');assert(!books.action('publish').disabled);
      assert.equal(button.style.color,preview.style.backgroundColor);assert.equal(button.style.backgroundColor,preview.style.color);
      tools.type('title','Hand tools');await tools.press('cancel');
      assert.equal(tools.field('title').value,defaults[2].title);assert(tools.find('[data-content-panel]').hidden);
      assert.equal(books.field('title').value,'Read & discover');assert.equal(b.writes().length,0);
      await b.db.collection('items').refresh();await b.settle();
      assert.equal(books.find('.hero-preview'),preview);
      assert.equal(photo.querySelector('figure+figure img').src,draftUrl);
      await books.press('publish');assert.match(books.status(),/Books text and colours published/);
      assert.equal(photo.querySelector('figure+figure img').src,draftUrl);
      assert.equal(b.writes().length,1);
      const {args}=b.writes()[0];
      assert.deepEqual(Object.keys(args).sort(),['p_category','p_content','p_expected_revision']);
      assert.equal(args.p_category,'books');assert.equal(args.p_expected_revision,0);
      assert.deepEqual(Object.keys(args.p_content).sort(),keys.slice().sort());
      assert.equal(args.p_content.description,'');assert.equal(args.p_content.title,'Read & discover');
      assert.deepEqual(b.rows[0],defaults[0]);assert.deepEqual(b.rows[2],defaults[2]);
      assert.equal(b.rows[1].revision,1);assert(books.action('publish').disabled);
      assert(b.calls.every(c=>['store_get_hero_photos','shop_hero_content','store_publish_hero_content'].includes(c.name)));
      books.type('title','Keep this draft');
      b.click(photo.querySelector('[data-photo-action=cancel]'));
      assert.equal(books.field('title').value,'Keep this draft');
      b.click(b.q('[data-view=sale]'));b.click(b.q('[data-view=stock]'));await b.settle();
      assert.equal(books.field('title').value,'Keep this draft');assert(!books.find('[data-content-panel]').hidden);
      await books.press('cancel');assert.equal(books.field('title').value,'Read & discover');
    }finally{b.close()}
  }
  {
    const b=await fixture('admin');
    try{
      const e=b.editor('objects');
      b.controls.read=data=>data.slice(1);await e.press('edit');
      assert(!e.action('retry').hidden);assert(e.find('[data-content-form]').hidden);
      b.controls.read=null;await e.press('retry');
      e.type('title','My local title');b.rows[0].revision=1;b.rows[0].title='A newer title';
      await e.press('publish');assert.match(e.status(),/changed elsewhere/);
      assert.equal(e.field('title').value,'My local title');assert(e.action('publish').disabled);
      assert.equal(e.action('cancel').textContent,'Reload latest');
      b.controls.read=()=>[];await e.press('cancel');assert.equal(e.field('title').value,'My local title');
      assert(!e.find('[data-content-form]').hidden);
      b.controls.read=null;await e.press('retry');assert.equal(e.field('title').value,'A newer title');
      e.type('title','My new title');b.controls.lost=2;await e.press('publish');
      assert.equal(e.action('publish').textContent,'Retry changes');assert(e.field('title').disabled);
      assert.equal(b.rows[0].revision,2);assert.equal(b.writes().length,3);
      await e.press('publish');assert.equal(b.rows[0].revision,2,'Must not publish twice');
      for(const w of b.writes().slice(1))assert.deepEqual(w.args,b.writes()[1].args);
      assert.match(e.status(),/published/);assert(!e.field('title').disabled);
      e.type('title','Another edit');
      b.controls.publish=()=>({error:{message:'Private provider message',code:'42501'},status:403});
      await e.press('publish');assert.match(e.status(),/steward access/);assert.doesNotMatch(e.status(),/Private/);
    }finally{b.close()}
  }
  {
    const b=await fixture();
    try{
      const payload=values(defaults[0]),publish=(changes={},key='objects',revision=0)=>b.db.publishHeroContent(key,revision,{...payload,...changes});
      for(const [key,limit] of Object.entries({eyebrow:45,title:32,emphasis:32,description:220,button_label:28,footnote:60})){
        await assert.rejects(()=>publish({[key]:'x'.repeat(limit+1)}),invalid);
      }
      for(const bad of [{title:''},{button_label:' '},{description:null},{url:'https://example.test/'},{background:'#fff'},
        {foreground:'#aabbccdd'},{foreground:'#fff0dc'},{title:'<em>Title</em>'},{footnote:'One\nTwo'}]){
        await assert.rejects(()=>publish(bad),invalid);
      }
      await assert.rejects(()=>publish({},'plants'),invalid);await assert.rejects(()=>publish({},'objects',-1),invalid);
      assert.equal(b.writes().length,0);
      b.controls.read=rows=>[rows[0],rows[0],rows[2]];await assert.rejects(()=>b.db.getHeroContent(),unavailable);
      for(const bad of [{category:'tools'},{revision:7},{title:'Unexpected result'}]){
        b.controls.publish=row=>({data:[{...row,...bad}]});
        await assert.rejects(()=>publish(),unavailable);
      }
    }finally{b.close()}
  }
  {
    const b=await fixture('reader');
    try{
      assert(!b.editor('objects').action('edit'));
      await assert.rejects(()=>b.db.publishHeroContent('objects',0,values(defaults[0])),e=>e.code==='permission');
      assert.equal(b.writes().length,0);
    }finally{b.close()}
  }
  console.log('PASS Homepage text & colours: independent previews, accessible colour choices, exact fields, role gate, draft preservation, conflict handling, retry without duplicate revision and unchanged photos.');
})().catch(e=>{console.error(e);process.exitCode=1});
