// Exercise the real Counter editor. Only image processing and storage are stubbed.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const source = fs.readFileSync(path.join(__dirname, '../product-photos.js'), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));

async function editor(t, category, { kind = 'product', lostReply = false } = {}) {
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
    calls.push({ file, book, backdrop, original });
    return original;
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

for (const category of ['objects','tools']) {
  test(category + ' uses the original photograph in all three slots', async t => {
    const e = await editor(t, category);
    for (const n of [1,2,3]) {
      if(n>1) e.slot(n).click();
      const input = await e.choose(n!==2);
      assert.equal(input.backdrop, undefined);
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
}

test('cancel drops the preview without a write', async t => {
  const e = await editor(t, 'objects');
  const attempted = await e.choose();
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
  const e = await editor(t, 'tools', { lostReply:true });
  const photo = await e.choose();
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

test('books, unclassified items, plants and homepage photos bypass object and tool framing', async t => {
  for (const [kind, category] of [
    ['product','books'], ['product','studio'], ['product',undefined],
    ['plant','objects'], ['hero','tools'], ['hero','books'],
  ]) {
    const e = await editor(t, category, { kind });
    const input = await e.choose();
    assert.equal(input.backdrop, undefined);
    assert.equal(input.book, kind === 'product' && category === 'books');
    assert.equal(e.action('toggle-backdrop'), null);
    assert.equal(e.writes.length, 0);
  }
});


test('the deployed uploader skips background assets and uses the original-photo bundle', () => {
  const dir = path.join(__dirname, '..');
  const hash = require('node:crypto').createHash('sha256').update(source).digest('hex').slice(0,12);
  assert.doesNotMatch(source, /photo-background|prepareBackdrop/);
  assert.doesNotMatch(fs.readFileSync(path.join(dir,'.github/workflows/pages.yml'),'utf8'),/cp -R photo-background/);
  assert.ok(fs.readFileSync(path.join(dir,'index.html'),'utf8').includes('product-photos.js?v='+hash));
});
