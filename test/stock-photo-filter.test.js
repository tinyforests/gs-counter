// Run the actual Counter markup, navigation and gallery together. Only the
// remote data and local file conversion are replaced with test fixtures.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');
const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const html = read('index.html').replace(/<script src="([^"]+)"><\/script>/g, (_, src) =>
  src.split('?')[0] === 'product-photos.js' ? '<script>' + read('product-photos.js') + '</script>' : '');
const tick = () => new Promise(resolve => setImmediate(resolve));
const product = (id, name, count, extra = {}) => ({
  id, name, sku: id, price: 12, stock: { hawthorn: count }, ...extra,
});
const catalogue = [
  product('001', 'Garden book', 2), product('002', 'Hand tool', 1),
  product('003', 'Already pictured', 4), product('004', 'Unpublished', 3),
  product('005', 'Not on shop', 1), product('006', 'Sold out', 0),
  product('007', 'Unknown', null), product('008', 'Closed studio only', null, {stock:{'mont-albert':3}}),
  product('009', 'Plant', 10, { scientificName: 'Example species' }),
  product('010', 'Plant format', 1, { plantSize: 'tube' }), product('011', 'Archived', 2, { archived: true }),
];

async function fixture({ items = catalogue, writable = true } = {}) {
  const calls = [], photos = new Map([['003', ['assets/original.jpg', null, null]]]);
  const subscribers = new Map(), errors = [], writes = [], reads = [];
  function metadata(id) {
    const imageUrls = (photos.get(id) || [null, null, null]).slice();
    return { itemId:id, imageUrls, imageUrl:imageUrls[0], eligible:id !== '005', published:id !== '004' };
  }
  const db = {
    reconcileStockChanges: async () => {}, pendingCheckouts: async () => [],
    collection(table) {
      const chain = {
        orderBy: () => chain, limit: () => chain,
        onSnapshot(fn) {
          const refresh = () => fn({docs:(table === 'items' ? items : []).map(item => ({id:item.id, data:()=>item}))});
          subscribers.set(table,refresh); refresh();
        },
      };
      return chain;
    },
    getStoreProductPhotos(ids) {
      return new Promise((resolve,reject) => calls.push({ ids:[...ids], reject, resolve:rows=>resolve(rows || ids.map(metadata)) }));
    },
    async getStoreProductPhoto(id) { reads.push(id); return metadata(id); },
    async publishStoreProductPhoto(id, change) {
      const row = metadata(id), slot = change.slot;
      assert.equal(change.expectedImageUrl,row.imageUrls[slot-1]);
      writes.push({id,slot});
      const imageUrl = 'assets/' + id + '-' + slot + '.jpg';
      row.imageUrls[slot-1] = imageUrl; photos.set(id,row.imageUrls);
      return { itemId:id, slot, imageUrl, published:true, eligible:true };
    },
  };
  const console = new VirtualConsole();
  console.on('jsdomError',error => errors.push(error));
  const dom = new JSDOM(html, {
    url:'https://counter.example.test/', runScripts:'dangerously', pretendToBeVisual:true, virtualConsole:console,
    beforeParse(w) {
      w.GS_CONFIG = {STUDIOS:[{id:'hawthorn',name:'Hawthorn'}]};
      const user = {id:async()=>'steward',me:async()=>({email:'steward@example.test'}),can:async()=>writable};
      w.claude = {use:async name=>name==='db'?db:name==='user'?user:null};
      w.URL.createObjectURL = () => 'blob:fixture';
      w.URL.revokeObjectURL = () => {};
    },
  });
  const w=dom.window,d=w.document,q=selector=>d.querySelector(selector);
  const checkErrors = () => {if(errors.length)throw errors[0]};
  await tick(); checkErrors();
  w.GSProductPhotos.resizeImage = async () => ({blob:new w.Blob(['jpeg'],{type:'image/jpeg'})});
  function click(selector) {
    const el=q(selector); assert(el,'Control missing: '+selector); assert.equal(el.disabled,false,selector);
    el.click(); checkErrors();
  }
  function search(value) {
    const input=q('#itemFind'); input.focus(); input.value=value;
    input.dispatchEvent(new w.Event('input')); checkErrors();
  }
  const filter = name=>click('[data-stock-filter="'+name+'"]');
  const shown = () => [...d.querySelectorAll('.photo-queue-row .photo-item')].map(row=>row.dataset.open);
  const count = () => parseInt(q('#photoQueueCount').textContent,10);
  const settle = async () => { await tick(); checkErrors(); };
  async function publish(slot) {
    click('[data-photo-slot="'+slot+'"]');
    const input=q('[data-product-photo] input[type=file]:not([capture])');
    Object.defineProperty(input,'files',{value:[new w.File(['source'],'photo.jpg',{type:'image/jpeg'})]});
    input.dispatchEvent(new w.Event('change')); await settle();
    click('[data-photo-action="publish"]'); await settle();
    assert.match(q('[data-product-photo]').textContent,/Photo published/);
  }
  click('[data-view="stock"]');
  return {w,d,q,calls,reads,writes,photos,click,filter,search,shown,count,publish,settle,refresh:table=>subscribers.get(table)(),
    close:()=>{checkErrors();dom.window.close()}};
}

(async()=>{
  {
    const b=await fixture();
    assert.equal(b.calls.length,0,'Stock remains independent of shop availability until the filter is opened');
    b.search('plant');b.filter('photos');assert.equal(b.q('#itemFind').value,'');
    assert.deepEqual(b.calls[0].ids.sort(),['001','002','003','004','005']);
    assert.equal(b.q('#reloadPhotos').disabled,true);assert.equal(b.q('.empty'),null);
    // Realtime refreshes and type-ahead while the initial request is still pending.
    b.filter('photos');assert.equal(b.calls.length,1,'A second tap does not restart an in-flight filter request');
    b.search('g');b.search('garden');b.q('#itemFind').setSelectionRange(2,2);b.refresh('sales');
    assert.equal(b.calls.length,1);b.calls[0].resolve();await b.settle();
    assert.equal(b.d.activeElement,b.q('#itemFind'));assert.equal(b.q('#itemFind').selectionStart,2);
    assert.deepEqual(b.shown(),['001']);assert.equal(b.count(),2);
    b.search('002');assert.deepEqual(b.shown(),['002']);b.search('sold out');assert.deepEqual(b.shown(),[]);
    assert.match(b.q('.empty').textContent,/match/i);assert.equal(b.q('#nAdd'),null);
    b.search('');assert.deepEqual(b.shown(),['001','002']);assert.equal(b.calls.length,1);
    assert.equal(b.q('[data-add], [data-sub], #startCount, #onlinePlantOrders'),null);
    b.click('.photo-queue-row .btn[data-open="001"]');await b.settle();assert.deepEqual(b.reads,['001']);
    const editor=b.q('[data-product-photo]');
    for(const slot of [1,2,3]){
      await b.publish(slot);assert.equal(b.count(),1);assert.equal(b.q('[data-product-photo]'),editor);
      assert.match(b.q('#photoQueueCount').textContent,/1 still needs a photo/);
      assert.deepEqual(b.shown(),['001','002']);b.refresh('notes');assert.equal(b.q('[data-product-photo]'),editor);
    }
    assert.deepEqual(b.writes,[1,2,3].map(slot=>({id:'001',slot})));assert.equal(b.calls.length,1);
    b.click('.photo-queue-editor [data-open]');assert.deepEqual(b.shown(),['002']);assert.equal(b.q('[data-product-photo]'),null);
    b.search('tool');b.filter('all');assert.equal(b.q('#itemFind').value,'');assert.ok(b.q('[data-open="001"]'));
    b.filter('photos');assert.equal(b.calls.length,2);b.calls[1].resolve();await b.settle();
    assert.deepEqual(b.shown(),['002']);assert.match(b.q('#photoQueueCount').textContent,/1 still needs a photo/);
    b.click('.photo-item[data-open="002"]');await b.settle();
    await b.publish(1);assert.equal(b.count(),0);assert.ok(b.q('[data-photo-slot="2"]'));
    b.click('.photo-queue-editor [data-open]');assert.deepEqual(b.shown(),[]);assert.match(b.q('.empty').textContent,/Every in-stock/);
    b.close();
  }
  {
    const b=await fixture();b.filter('photos');b.calls[0].reject(new Error('offline'));await b.settle();
    assert.match(b.q('#reloadPhotos').textContent,/Retry/);assert.equal(b.q('.empty'),null);
    b.search('book');b.refresh('items');assert.equal(b.calls.length,1,'A failed load does not spin on rerender');
    b.click('#reloadPhotos');b.calls[1].resolve([]);await b.settle();
    assert.equal(b.q('.empty'),null,'Missing metadata must not create an empty queue');
    b.click('#reloadPhotos');b.calls[2].resolve();await b.settle();assert.deepEqual(b.shown(),['001']);
    b.search('');b.photos.set('001',['assets/new.jpg',null,null]);b.click('#reloadPhotos');
    b.calls[3].resolve();await b.settle();assert.deepEqual(b.shown(),['002']);assert.equal(b.calls.length,4);
    b.close();
  }
  {
    const items=[product('001','First',1),product('002','Second',1)];
    const b=await fixture({items});b.filter('photos');items[0].stock.hawthorn=0;b.refresh('items');
    assert.equal(b.calls.length,2);b.calls[1].resolve();await b.settle();b.calls[0].resolve();await b.settle();
    assert.deepEqual(b.shown(),['002'],'Late older response must not restore a sold-out product');
    items[1].stock.hawthorn=0;b.refresh('items');assert.deepEqual(b.shown(),[]);assert.equal(b.count(),0);
    assert.equal(b.calls.length,2,'No metadata request when there are no stock candidates');b.close();
  }
  {
    const items=[product('001','Book',1),product('002','Tool',1)];
    const b=await fixture({items});b.filter('photos');b.calls[0].resolve();await b.settle();
    b.click('.photo-item[data-open="001"]');await b.settle();assert.ok(b.q('[data-product-photo]'));
    b.click('[data-view="sale"]');items[0].stock.hawthorn=0;b.refresh('items');
    b.click('[data-view="stock"]');assert.equal(b.calls.length,2);
    assert.deepEqual(b.calls[1].ids,['002']);b.calls[1].resolve();await b.settle();
    assert.equal(b.count(),1,'A stale editor selection must not block the refreshed list after switching tabs');
    assert.deepEqual(b.shown(),['002']);assert.equal(b.q('[data-product-photo]'),null);b.close();
  }
  {
    const b=await fixture({writable:false});
    assert.equal(b.q('[data-stock-filter="photos"]'),null);assert.equal(b.calls.length,0);b.close();
  }
  console.log('PASS Stock photo filter: current-studio eligibility, search and typing, stale replies, retry, no duplicates, all three uploads in one editor, completion and read-only access.');
})().catch(error=>{console.error(error);process.exitCode=1});
