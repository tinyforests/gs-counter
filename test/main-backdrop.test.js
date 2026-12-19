// Exercise the real Counter editor. Only image processing and storage are stubbed.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const source = fs.readFileSync(path.join(__dirname, '../product-photos.js'), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));

async function editor(t, category, { kind = 'product', fail = false, lostReply = false } = {}) {
  const dom = new JSDOM('<section></section>', { runScripts:'outside-only', url:'https://counter.example.test/' });
  t.after(() => dom.window.close());
  const w = dom.window, host = w.document.querySelector('section');
  const live = new Map(), calls = [], writes = [];
  let number = 0;
  w.URL.createObjectURL = blob => {
    const url = 'blob:preview-' + (++number);
    live.set(url, blob);
    return url;
  };
  w.URL.revokeObjectURL = url => live.delete(url);
  w.eval(source);
  const api = w.GSProductPhotos;
  const jpeg = (data, width, height) => ({ blob:new w.Blob([data], { type:'image/jpeg' }), width, height });
  api.resizeImage = async (file, book, backdrop) => {
    const original = jpeg('cleaned image', 1600, 1200);
    const framed = backdrop && !fail ? jpeg('framed image', 1200, 1500) : null;
    calls.push({ file, book, backdrop, original, framed });
    return backdrop ? { ...(framed || original), backdrop:{ category:backdrop, original, framed } } : original;
  };

  // The stored shop category is authoritative, regardless of the editable item label.
  const item = { id:'item-1', name:'Book stand', sku:'BK001' };
  const urls = ['assets/main.jpg', 'assets/two.jpg', 'assets/three.jpg'];
  const meta = { itemId:item.id, category, imageUrl:urls[0], imageUrls:urls, eligible:true, published:true };
  const read = async () => meta;
  const write = async (id, change) => {
    writes.push({ id, ...change });
    if (lostReply && writes.length === 1) throw Object.assign(Error('Offline'), { code:'unavailable' });
    return { ...meta, slot:change.slot, imageUrl:'assets/published-' + change.slot + '.jpg' };
  };
  const db = { getStoreProductPhoto:read, publishStoreProductPhoto:write };
  const options = { item, db, canWrite:true };
  if (kind === 'plant') {
    Object.assign(item, { scientificName:'Themeda triandra', plantSize:'14cm' });
    Object.assign(meta, { species:item.scientificName, plantSize:item.plantSize, speciesId:'plant-1' });
    Object.assign(db, { getPlantPhoto:read, publishPlantPhoto:write });
  } else if (kind === 'hero') {
    delete options.item;
    options.hero = category;
    meta.categoryId = 'slide-1';
    Object.assign(db, { getHeroPhoto:read, publishHeroPhoto:write });
  }
  const mount = () => api.mount(host, options);
  mount();
  await tick();
  const action = name => host.querySelector('[data-photo-action="' + name + '"]');
  const slot = n => host.querySelector('[data-photo-slot="' + n + '"]');
  const preview = () => live.get(host.querySelector('img[src^="blob:"]')?.src);
  async function choose(camera = false) {
    const input = host.querySelector('input[type=file]' + (camera ? '[capture]' : ':not([capture])'));
    const file = new w.File(['original phone metadata'], 'photo.jpg', { type:'image/jpeg' });
    Object.defineProperty(input, 'files', { value:[file] });
    input.dispatchEvent(new w.Event('change'));
    await tick();
    assert.equal(action('publish')?.disabled, false);
    return calls.at(-1);
  }
  async function publish() { action('publish').click(); await tick(); }
  return { action, slot, mount, choose, publish, preview, live, urls, writes };
}

test('Object main photo previews the backdrop, allows the original and leaves other slots alone', async t => {
  const e = await editor(t, 'objects');
  const main = await e.choose(true);
  assert.equal(main.backdrop, 'objects');
  assert.equal(main.book, false);
  assert.equal(e.preview(), main.framed.blob);
  assert.equal(e.action('toggle-backdrop').textContent, 'Use original');
  e.action('toggle-backdrop').click();
  assert.equal(e.preview(), main.original.blob);
  assert.notEqual(e.preview(), main.file);
  assert.equal(e.action('toggle-backdrop').textContent, 'Use clay background');
  assert.equal(e.live.size, 1);
  e.mount();
  assert.equal(e.preview(), main.original.blob);
  assert.equal(e.writes.length, 0);
  e.action('toggle-backdrop').click();
  const selected = main.framed;
  await e.publish();
  assert.equal(e.writes[0].blob, selected.blob);
  assert.equal(e.writes[0].slot, 1);
  assert.equal(e.writes[0].expectedImageUrl, e.urls[0]);
  assert.equal(e.live.size, 0);
  for (const n of [2,3]) {
    e.slot(n).click();
    const detail = await e.choose();
    assert.equal(detail.backdrop, null);
    assert.equal(detail.book, false);
    assert.equal(e.action('toggle-backdrop'), null);
    assert.equal(e.preview(), detail.original.blob);
    await e.publish();
    assert.equal(e.writes[n-1].slot, n);
    assert.equal(e.writes[n-1].expectedImageUrl, e.urls[n-1]);
    assert.equal(e.writes[n-1].blob, detail.original.blob);
  }
  assert.equal(new Set(e.writes.map(x => x.operationId)).size, 3);
});

test('Tools use the original photograph in all three slots', async t => {
  const e = await editor(t, 'tools');
  for (const n of [1,2,3]) {
    if(n>1) e.slot(n).click();
    const input = await e.choose(n!==2);
    assert.equal(input.backdrop, null);
    assert.equal(input.book, false);
    assert.equal(e.action('toggle-backdrop'), null);
    assert.equal(e.action('refine-backdrop'), null);
    assert.equal(e.preview(), input.original.blob);
    assert.notEqual(e.preview(), input.file);
    assert.equal(e.writes.length,n-1);
    await e.publish();
    const saved=e.writes[n-1];
    assert.equal(saved.blob,input.original.blob);
    assert.equal(saved.slot,n);
    assert.equal(saved.expectedImageUrl,e.urls[n-1]);
    assert.equal(e.live.size,0);
  }
  assert.equal(new Set(e.writes.map(x => x.operationId)).size,3);
});
test('an uncertain edge leaves the original ready to publish or cancel', async t => {
  const e = await editor(t, 'objects', { fail:true });
  const attempted = await e.choose();
  assert.equal(attempted.backdrop, 'objects');
  assert.equal(e.preview(), attempted.original.blob);
  assert.equal(e.action('toggle-backdrop'), null);
  e.action('cancel').click();
  assert.equal(e.live.size, 0);
  assert.equal(e.writes.length, 0);
  const replacement = await e.choose(true);
  await e.publish();
  assert.equal(e.writes[0].blob, replacement.original.blob);
});

test('a lost publication reply locks the selected version and retries the identical operation', async t => {
  const e = await editor(t, 'objects', { lostReply:true });
  const photo = await e.choose();
  e.action('toggle-backdrop').click();
  await e.publish();
  e.mount();
  assert.equal(e.action('publish').textContent, 'Retry same photo');
  assert.ok(!e.action('toggle-backdrop') || e.action('toggle-backdrop').disabled);
  assert.equal(e.action('camera').disabled, true);
  assert.equal(e.slot(2).disabled, true);
  assert.equal(e.preview(), photo.original.blob);
  await e.publish();
  assert.equal(e.writes.length, 2);
  assert.ok(e.writes[0].operationId);
  for (const write of e.writes) {
    assert.equal(write.blob, photo.original.blob);
    assert.equal(write.slot, 1);
    assert.equal(write.operationId, e.writes[0].operationId);
    assert.equal(write.expectedImageUrl, e.urls[0]);
  }
});

test('books, unclassified items, plants and homepage photos bypass object framing', async t => {
  for (const [kind, category] of [
    ['product','books'], ['product','studio'], ['product',undefined],
    ['plant','objects'], ['hero','objects'], ['hero','tools'], ['hero','books'],
  ]) {
    const e = await editor(t, category, { kind });
    const input = await e.choose();
    assert.equal(input.backdrop, null);
    assert.equal(input.book, kind === 'product' && category === 'books');
    assert.equal(e.action('toggle-backdrop'), null);
    assert.equal(e.writes.length, 0);
  }
});

test('the automatic selector rejects empty, ambiguous and clipped silhouettes', async () => {
  const { silhouette } = await import('../photo-background/v1/frame.mjs');
  const pixels = new Float32Array(320 * 320);
  assert.equal(silhouette(null), null);
  assert.equal(silhouette(pixels), null);
  const rect = (x, y, w, h, value) => {
    for (let r=y; r<y+h; r++) pixels.fill(value, r*320+x, r*320+x+w);
  };
  rect(100,30,120,240,.25);
  assert.equal(silhouette(pixels), null);
  rect(100,30,120,240,.99);
  rect(120,60,80,60,0);
  rect(45,70,3,2,.99);
  const shape = silhouette(pixels);
  assert.equal(shape.alpha[40*320+102], 255);
  assert.equal(shape.alpha[65*320+144], 0, 'keep a handle opening');
  assert.equal(shape.alpha[70*320+45], 0, 'drop tiny specks');
  rect(110,0,50,35,.99);
  assert.equal(silhouette(pixels), null);
});

test('tools keep a narrow attached spring but reject isolated background fragments', async () => {
  const { silhouette } = await import('../photo-background/v1/frame.mjs');
  const pixels = new Float32Array(320*320);
  const rect = (x,y,w,h,v) => {
    for (let row=y;row<y+h;row++) pixels.fill(v,row*320+x,row*320+x+w);
  };
  rect(85,50,55,210,.97);
  rect(166,50,55,210,.97);
  rect(140,130,26,2,.7);
  rect(250,135,7,40,.94);
  const tool = silhouette(pixels,true);
  assert.ok(tool.alpha[130*320+154] > tool.floor);
  assert.equal(tool.alpha[155*320+252], 0);
  assert.equal(tool.alpha[110*320+154], 0);
  rect(90,0,20,60,.99);
  assert.equal(silhouette(pixels,true), null);
});

test('the object and its right-hand shadow fit the clay frame, even for a tall or wide piece', async () => {
  const { placement, getMask, render } = await import('../photo-background/v1/frame.mjs');
  for (const [w,h] of [[400,1200],[1200,400],[820,900],[500,500]]) {
    const p=placement(w,h);
    assert.ok(p.x>=59.99 && p.y>=164.99);
    assert.ok(p.offset>0 && p.x+p.offset+p.width*p.stretch<=1140.01);
    assert.ok(p.x+p.width<=1140.01 && p.y+p.height<=1335.01);
    assert.ok(Math.abs(p.width/p.height-w/h)<1e-8);
  }
  assert.equal(await getMask({},'tools'),null);
  assert.equal(render({},'tools',{}),null);
});

test('deployment contains the local, versioned model, runtime and editor', () => {
  const hash = bytes => require('node:crypto').createHash('sha256').update(bytes).digest('hex');
  const root = path.join(__dirname, '..');
  const read = file => fs.readFileSync(path.join(root,file));
  const folder = 'photo-background/v1/';
  assert.match(read('.github/workflows/pages.yml').toString(), /cp -R photo-background _site\//);
  assert.equal(hash(read(folder+'u2netp.onnx')), '309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8');
  for (const name of ['frame.mjs','mask.mjs','refine.mjs','ort.wasm.min.mjs','ort-wasm-simd-threaded.mjs',
    'ort-wasm-simd-threaded.wasm','U2NET-LICENSE.txt','ORT-LICENSE.txt','ORT-ThirdPartyNotices.txt','REMBG-LICENSE.txt']) {
    assert.ok(read(folder+name).length, name);
  }
  assert.ok(read('index.html').includes('product-photos.js?v='+hash(read('product-photos.js')).slice(0,12)));
  const frame = folder+'frame.mjs?v='+hash(read(folder+'frame.mjs')).slice(0,12);
  assert.equal(read('product-photos.js').toString().split(frame).length-1, 2);
});
