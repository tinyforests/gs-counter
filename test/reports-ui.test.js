const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {JSDOM}=require('jsdom');
const source=fs.readFileSync(path.join(__dirname,'../reports.js'),'utf8');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function until(check){for(let i=0;i<200;i++){if(check())return;await tick()}throw Error('Reports UI did not reach expected state')}
const empty=()=>({sales:[],visits:[],notes:[]});
const at=day=>Date.parse(day+'T02:00:00Z');
const sale=(id,day,total=1,extra={})=>({id,day,studio:'hawthorn',createdAt:at(day),total,customerName:'Example '+id,lines:[{name:'Example book',qty:1}],itemCount:1,method:'cash',note:'',voided:false,...extra});
const visit=(id,day,extra={})=>({id,day,studio:'hawthorn',at:at(day),...extra});
const note=(id,day,extra={})=>({id,day,studio:'hawthorn',at:at(day),body:'Note '+id,kind:'note',done:false,stewardEmail:'steward@example.test',...extra});
function boot({response=empty(),getReports,now='2026-10-04T13:30:00Z'}={}){
  const dom=new JSDOM('<main id="reports"></main>',{url:'https://counter.example.test',runScripts:'outside-only',pretendToBeVisual:true});
  const w=dom.window,OriginalDate=w.Date;
  w.Date=class extends OriginalDate{constructor(...args){super(...(args.length?args:[now]))}static now(){return OriginalDate.parse(now)}};
  w.eval(source);
  const b={dom,w,d:w.document,host:w.document.getElementById('reports'),calls:[],downloads:[]};
  const db={getReports:async range=>{b.calls.push({...range});return getReports?getReports(range,b.calls.length):response}};
  b.invalidate=()=>w.GSReports.invalidate(db);
  const options={db,studios:[{id:'hawthorn',name:'Hawthorn'},{id:'mont-albert',name:'Mont Albert (closed)'}],currentStudio:'hawthorn',downloads:{save:async file=>b.downloads.push(file)}};
  b.action=name=>b.host.querySelector(`[data-report-action="${name}"]`);
  b.input=(name,value,event='input')=>{const input=b.host.querySelector(`[name="${name}"]`);input.value=value;input.dispatchEvent(new w.Event(event,{bubbles:true}));return input};
  b.select=(name,value)=>b.input(name,value,'change');
  b.apply=(from,to,studio)=>{if(from)b.input('from',from);if(to)b.input('to',to);if(studio)b.select('studio',studio);b.host.querySelector('form').dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}))};
  b.ready=()=>until(()=>b.host.getAttribute('aria-busy')==='false'&&b.host.querySelector('[data-report-total]'));
  b.total=key=>b.host.querySelector(`[data-report-total="${key}"] strong`)?.textContent;
  b.rows=()=>[...b.host.querySelectorAll('[data-report-summary] tbody tr')].map(tr=>[...tr.children].map(td=>td.textContent));
  b.remount=()=>{const next=b.d.createElement('main');b.host.replaceWith(next);b.host=next;w.GSReports.mount(next,options)};
  w.GSReports.mount(b.host,options);return b;
}

(async()=>{let checks=0;
  // It is already Monday in Melbourne while UTC is still Sunday, at the DST transition.
  {
    const b=boot();await b.ready();assert.deepEqual(b.calls,[{from:'2026-09-06',to:'2026-10-05',studio:'hawthorn'}]);
    assert.equal(b.rows().length,30);assert.deepEqual(b.rows()[0],['6 Sept 2026','0','0','$0.00','0']);
    assert.ok(b.host.querySelector('option[value="mont-albert"]'));
    b.action('preset-week').click();assert.equal(b.host.querySelector('[name="from"]').value,'2026-09-29');assert.equal(b.calls.length,1,'Preset does not fetch until Apply dates');
    b.action('preset-today').click();assert.equal(b.host.querySelector('[name="from"]').value,'2026-10-05');
    b.action('preset-year').click();assert.equal(b.host.querySelector('[name="from"]').value,'2026-01-01');assert.equal(b.calls.length,1);
    b.apply();await b.ready();assert.equal(b.calls[1].from,'2026-01-01');b.dom.window.close();checks++;
  }
  // Inclusive calendar buckets have no skipped or duplicated dates across either DST change.
  {
    const data={sales:[sale('end','2026-04-06',10),sale('outside','2026-04-07',999)],visits:[visit('start','2026-04-04'),visit('middle','2026-04-05'),visit('end','2026-04-06')],notes:[]};
    const b=boot({response:data});await b.ready();b.apply('2026-04-04','2026-04-06');await b.ready();
    assert.equal(b.rows().length,3);assert.deepEqual(b.rows().map(row=>row[1]),['1','1','1']);assert.equal(b.total('amount'),'$10.00');assert.equal(b.total('visitors'),'3');
    b.apply('2026-10-03','2026-10-05');await b.ready();assert.equal(b.rows().length,3);assert.ok(b.rows().every(row=>row.slice(1).join('|')==='0|0|$0.00|0'));
    b.dom.window.close();checks++;
  }
  // Monday weeks and calendar months clip to the requested range and retain zero groups.
  {
    const b=boot();await b.ready();b.apply('2026-01-30','2026-02-03');await b.ready();b.select('group','week');
    assert.deepEqual(b.rows().map(row=>row[0]),['30 Jan 2026 – 1 Feb 2026','2 Feb 2026 – 3 Feb 2026']);
    b.select('group','month');assert.deepEqual(b.rows().map(row=>row[0]),['30 Jan 2026 – 31 Jan 2026','1 Feb 2026 – 3 Feb 2026']);
    b.apply('2024-02-28','2024-03-01');await b.ready();assert.deepEqual(b.rows().map(row=>row[0]),['28 Feb 2024 – 29 Feb 2024','1 Mar 2024']);
    b.apply('2025-12-31','2026-01-02');await b.ready();b.select('group','week');assert.deepEqual(b.rows().map(row=>row[0]),['31 Dec 2025 – 2 Jan 2026']);b.dom.window.close();checks++;
  }
  // Invoices are recorded value, voids are excluded, and online sales are not visitors.
  {
    const day='2026-10-05',data={sales:[sale('cash',day,.1),sale('invoice',day,.2,{method:'invoice'}),sale('online',day,5,{method:'square-online'}),sale('void',day,999,{voided:true}),sale('closed',day,50,{studio:'mont-albert'})],visits:[visit('v',day),visit('other',day,{studio:'mont-albert'})],notes:[note('n',day)]};
    const b=boot({response:data});await b.ready();assert.equal(b.total('sales'),'3');assert.equal(b.total('amount'),'$5.30');assert.equal(b.total('visitors'),'1');
    assert.match(b.host.textContent,/1 invoice record totalling \$0\.20/);assert.match(b.host.textContent,/do not confirm payment was collected/);
    assert.match(b.host.querySelector('[data-report-sales]').textContent,/Invoice — pay later/);assert.match(b.host.querySelector('[data-report-sales]').textContent,/Voided — excluded/);
    b.select('channel','studio');assert.equal(b.total('sales'),'2');assert.equal(b.total('amount'),'$0.30');assert.equal(b.total('visitors'),'1');
    b.select('channel','online');assert.equal(b.total('sales'),'1');assert.equal(b.total('amount'),'$5.00');assert.equal(b.total('visitors'),'1');
    b.select('channel','all');b.apply('2026-10-05','2026-10-05','all');await b.ready();assert.equal(b.total('sales'),'4');assert.equal(b.total('amount'),'$55.30');assert.equal(b.total('visitors'),'2');b.dom.window.close();checks++;
  }
  // The same sale-derived visitors must appear in the day strip, totals and CSV.
  {
    const day='2026-12-17',next='2026-12-18',cut=Date.parse('2026-12-17T01:25:00Z');
    const first=sale('basket',day,20,{createdAt:cut,method:'square',lines:[{name:'Plant',qty:4}],itemCount:4});
    const data={sales:[sale('earlier',day,10,{createdAt:cut-1}),first,
      sale('online',day,7,{method:'square-online'}),sale('other',day,4,{studio:'mont-albert'}),
      sale('void',day,7,{voided:true}),sale('next',next,8,{method:'invoice',createdAt:Date.parse('2026-12-17T13:00:00Z')})],
      visits:[visit('companion',day)],notes:[]};
    const b=boot({response:data,now:'2026-12-18T01:30:00Z'});await b.ready();
    const api=b.w.GSReports;
    assert.equal(api.businessDay(data.sales[5].createdAt),next,'Melbourne midnight');
    assert.deepEqual({...api.buyersToday([...data.sales,first],'hawthorn',day)},{sold:2,automatic:1});
    b.apply(day,next,'hawthorn');await b.ready();
    assert.equal(b.total('visitors'),'3');
    assert.deepEqual(b.rows().map(row=>row.slice(1,3)),[['2','3'],['1','1']]);
    b.select('channel','online');
    assert.equal(b.total('visitors'),'3');assert.equal(b.total('sales'),'1');
    b.action('csv-summary').click();await tick();
    assert.match(b.downloads[0].data,/"2026-12-17","2026-12-17","Hawthorn","online","2","1","7.00"/);
    b.select('group','week');assert.equal(b.rows()[0][1],'3');
    first.voided=true;b.invalidate();b.remount();await b.ready();
    assert.equal(b.total('visitors'),'2');assert.equal(b.total('sales'),'1');
    assert.equal(b.calls.at(-1).from,day);assert.equal(b.host.querySelector('[name="channel"]').value,'online');
    first.voided=false;b.invalidate();b.remount();await b.ready();
    assert.equal(b.total('visitors'),'3');b.dom.window.close();checks++;
  }
  // Notes search/type/status is independent of headline totals and respects historical dates.
  {
    const day='2026-10-05',data={sales:[sale('s',day,9)],visits:[visit('v',day)],notes:[note('a',day,{kind:'request',body:'Find Banksia seedlings'}),note('b',day,{kind:'request',body:'Banksia collected',done:true}),note('c',day,{body:'Banksia note'}),note('old','2026-01-01',{kind:'request',body:'Older open request'})]};
    const b=boot({response:data});await b.ready();assert.equal(b.host.querySelector('[data-report-section="summary"]').hidden,false);assert.equal(b.host.querySelector('[data-report-section="notes"]').hidden,true);
    b.action('section-notes').click();assert.equal(b.host.querySelector('[data-report-section="summary"]').hidden,true);assert.equal(b.host.querySelector('[data-report-section="notes"]').hidden,false);
    const search=b.host.querySelector('[name="notesSearch"]');search.focus();b.input('notesSearch','BANKSIA');b.select('noteType','request');b.select('noteStatus','open');
    assert.equal(b.host.querySelectorAll('[data-report-notes] article').length,1);assert.match(b.host.querySelector('[data-report-notes]').textContent,/Find Banksia/);assert.doesNotMatch(b.host.querySelector('[data-report-notes]').textContent,/Older open/);
    assert.equal(b.total('sales'),'1');assert.equal(b.total('visitors'),'1');assert.equal(b.total('notes'),'3');assert.match(b.host.textContent,/Open requests from earlier dates are not included/);
    b.remount();assert.equal(b.calls.length,1);assert.equal(b.host.querySelector('[name="notesSearch"]').value,'BANKSIA');assert.equal(b.host.querySelector('[data-report-section="notes"]').hidden,false);
    b.action('csv-notes').click();await tick();assert.match(b.downloads[0].data,/Find Banksia/);assert.doesNotMatch(b.downloads[0].data,/Banksia collected|Banksia note|Older open/);b.dom.window.close();checks++;
  }
  // Every returned record is counted/exported despite bounded DOM; no old 500/300/2000 UI caps.
  {
    const day='2026-10-05',data={sales:Array.from({length:1001},(_,i)=>sale('s'+i,day,.1)),visits:Array.from({length:2001},(_,i)=>visit('v'+i,day)),notes:Array.from({length:301},(_,i)=>note('n'+i,day,{body:i===300?'Find the final note':'Note '+i}))};
    const b=boot({response:data});await b.ready();assert.equal(b.total('sales'),'1001');assert.equal(b.total('amount'),'$100.10');assert.equal(b.total('visitors'),'2001');assert.equal(b.total('notes'),'301');
    assert.equal(b.host.querySelectorAll('[data-report-sales] article').length,50);assert.equal(b.host.querySelectorAll('[data-report-notes] article').length,50);
    b.action('section-sales').click();b.action('more-sales').click();assert.equal(b.host.querySelectorAll('[data-report-sales] article').length,100);assert.equal(b.total('sales'),'1001');
    b.action('csv-sales').click();await tick();assert.match(b.downloads[0].data,/Example s1000/);assert.equal(b.downloads[0].data.split('\r\n').filter(Boolean).length,1002);
    b.action('section-notes').click();b.input('notesSearch','final note');assert.equal(b.host.querySelectorAll('[data-report-notes] article').length,1);assert.equal(b.total('notes'),'301');b.dom.window.close();checks++;
  }
  // Drilldown cards preserve the applied scope and list exactly the contributing records.
  {
    const day='2026-12-18',data={sales:[sale('buyer',day,9),sale('void',day,99,{voided:true}),sale('online',day,3,{method:'square-online'})],visits:[visit('manual',day)],notes:[note('a',day,{kind:'request'}),note('b',day)]};
    const b=boot({response:data,now:'2026-12-18T04:00:00Z'});await b.ready();
    const click=key=>b.host.querySelector('[data-report-total="'+key+'"]').click();
    const visible=key=>!b.host.querySelector('[data-report-section="'+key+'"]').hidden;
    b.select('channel','studio');click('visitors');assert.ok(visible('visitors'));assert.equal(b.host.querySelectorAll('[data-report-visitors] article').length,2);
    assert.match(b.host.querySelector('[data-report-visitors]').textContent,/Buyer visit/);assert.match(b.host.querySelector('[data-report-visitors]').textContent,/Manual visitor entry/);
    click('sales');assert.ok(visible('sales'));assert.equal(b.host.querySelectorAll('[data-report-sales] article').length,1);assert.match(b.host.querySelector('[data-report-sales]').textContent,/Example buyer/);
    click('amount');assert.ok(visible('sales'));assert.equal(b.host.querySelectorAll('[data-report-sales] article').length,1);
    click('notes');b.select('noteType','request');assert.equal(b.host.querySelectorAll('[data-report-notes] article').length,1);click('notes');assert.ok(visible('notes'));assert.equal(b.host.querySelectorAll('[data-report-notes] article').length,2);assert.equal(b.calls.length,1);assert.equal(b.host.querySelector('[name="channel"]').value,'studio');b.dom.window.close();checks++;
  }
  // A stale successful or failing response cannot replace the latest request; errors retain labelled old data.
  {
    const deferred=[];const b=boot({getReports:()=>new Promise((resolve,reject)=>deferred.push({resolve,reject}))});
    b.apply('2026-09-01','2026-09-02');await until(()=>deferred.length===2);deferred[1].resolve({sales:[sale('new','2026-09-02',2)],visits:[],notes:[]});await b.ready();
    deferred[0].resolve({sales:[sale('old','2026-10-05',999)],visits:[],notes:[]});await tick();assert.equal(b.total('amount'),'$2.00');assert.match(b.host.querySelector('[data-report-scope]').textContent,/1 Sept 2026 – 2 Sept 2026/);
    b.remount();assert.equal(b.calls.length,2);b.apply('2026-08-01','2026-08-02');await until(()=>deferred.length===3);deferred[2].reject(Error('private backend detail'));await until(()=>b.host.getAttribute('aria-busy')==='false');
    assert.equal(b.total('amount'),'$2.00');assert.match(b.host.querySelector('[data-report-scope]').textContent,/Previously loaded/);assert.equal(b.host.querySelector('[name="from"]').value,'2026-08-01');assert.equal(b.host.textContent.includes('private backend detail'),false);
    b.action('reload').click();await until(()=>deferred.length===4);assert.deepEqual(b.calls[3],{from:'2026-09-01',to:'2026-09-02',studio:'hawthorn'});deferred[3].resolve(empty());await b.ready();assert.equal(b.total('sales'),'0');b.dom.window.close();checks++;
  }
  // Inclusive date validation and complete-response guards prevent plausible but false zero reports.
  {
    let response={sales:[sale('a','2026-10-05',3)],visits:[],notes:[]};const b=boot({getReports:async()=>response});await b.ready();
    b.apply('2026-10-06','2026-10-05');await tick();assert.equal(b.calls.length,1);assert.match(b.host.textContent,/From on or before To/);assert.equal(b.total('amount'),'$3.00');
    response={sales:[],visits:[]};b.apply('2026-10-05','2026-10-05');await until(()=>b.host.getAttribute('aria-busy')==='false');assert.match(b.host.textContent,/Could not load a complete report/);assert.equal(b.total('amount'),'$3.00');
    response={sales:[sale('same','2026-10-05'),sale('same','2026-10-05')],visits:[],notes:[]};b.action('reload').click();await until(()=>b.host.getAttribute('aria-busy')==='false');assert.equal(b.total('amount'),'$3.00');b.dom.window.close();checks++;
  }
  // User-entered text is inert HTML and CSV formula prefixes are neutralised.
  {
    const day='2026-10-05',data={sales:[sale('s',day,8,{customerName:'=1+1',note:'@SUM(A1:A9)',lines:[{name:'+CMD',qty:1}]})],visits:[],notes:[note('n',day,{body:' \t=HYPERLINK("https://example.test")\n<img src=x onerror=alert(1)>',stewardEmail:'-danger'})]};
    const b=boot({response:data});await b.ready();assert.equal(b.host.querySelector('img'),null);assert.match(b.host.querySelector('[data-report-notes]').textContent,/<img src=x/);
    b.action('csv-sales').click();await tick();const saleCSV=b.downloads[0].data;assert.ok(saleCSV.includes('"\'=1+1"'));assert.ok(saleCSV.includes('"\'@SUM(A1:A9)"'));assert.ok(saleCSV.includes('"\'+CMD"'));assert.match(saleCSV,/2026-10-05/);
    b.action('csv-notes').click();await tick();assert.ok(b.downloads[1].data.includes('"\' \t=HYPERLINK(""https://example.test"")'));assert.ok(b.downloads[1].data.includes('"\'-danger"'));
    b.action('csv-summary').click();await tick();assert.match(b.downloads[2].data,/Recorded amount AUD/);assert.match(b.downloads[2].filename,/2026-09-06-to-2026-10-05/);b.dom.window.close();checks++;
  }
  console.log(`PASS ${checks} Reports UI checks: Melbourne/DST inclusive dates, zero groups, cents/voids/invoices/channels, historical notes filters, full-range pagination/CSV, remount and stale/error handling, and safe exports.`);
})().catch(error=>{console.error(error);process.exitCode=1});
