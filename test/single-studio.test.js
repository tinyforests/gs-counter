/**
 * One open studio (Hawthorn), with Mont Albert closed and listed in
 * PAST_STUDIOS — the live configuration from December 2026.
 *
 * The other tests run two open studios on purpose, because the code still
 * supports more than one and per-studio stock isolation has to keep working.
 * This one covers what a single studio changes, and the case that actually
 * bit: an iPad whose saved studio no longer exists.
 */
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const fs = require('fs');
const path = require('path').join(__dirname, '..') + '/';

function boot({ savedStudio } = {}) {
  const T = {
    stewards: [{ email: 'michele@gardenerandson.com', name: 'Michele', role: 'steward' }],
    items: [
      // as the live database looks after the Mont Albert counts were cleared:
      // priced and numbered, but not counted anywhere yet
      { id: 'i1', name: 'Wombat, small', sku: '001', price: 85, low_at: 0, stock: {}, archived: false },
      { id: 'i2', name: 'Tube stock', sku: '002', price: 25.02, low_at: 5, stock: { hawthorn: 12 }, archived: false },
    ],
    sales: [
      // a sale recorded before the closure keeps its studio
      { id: 's1', created_ms: Date.now() - 86400000, day: '2026-12-04', studio: 'mont-albert',
        customer_name: 'Bev', total: 40, method: 'cash', lines: [], item_count: 1, voided: false },
    ],
    movements: [], visits: [], notes: [], plant_online_orders: [], customers: [], daily_history: [],
  };
  const listeners = [];
  const from = table => {
    const q = {
      _f: [], _op: null, _payload: null,
      select() { q._op = 'select'; return q; }, order() { return q; }, limit() { return q; }, range(from, to) { q._range = [from, to]; return q; },
      eq(c, v) { q._f.push(r => String(r[c]) === String(v)); return q; },
      insert(row) { q._op = 'insert'; q._payload = row; return q; },
      update(patch) { q._op = 'update'; q._payload = patch; return q; },
      delete() { q._op = 'delete'; return q; },
      maybeSingle() { return q._run().then(r => ({ data: (r.data || [])[0] || null, error: r.error })); },
      _run() {
        const match = () => { const rows = T[table].filter(r => q._f.every(f => f(r))); return q._range ? rows.slice(q._range[0], q._range[1] + 1) : rows; };
        if (q._op === 'insert') {
          const rows = Array.isArray(q._payload) ? q._payload : [q._payload];
          rows.forEach(r => T[table].push(JSON.parse(JSON.stringify(r))));
          listeners.forEach(l => l(table));
          return Promise.resolve({ data: rows, error: null });
        }
        if (q._op === 'update') {
          if (!q._f.length) return Promise.resolve({ data: null, error: { message: 'unfiltered update refused' } });
          const rows = match();
          rows.forEach(r => Object.assign(r, JSON.parse(JSON.stringify(q._payload))));
          listeners.forEach(l => l(table));
          return Promise.resolve({ data: rows, error: null });
        }
        return Promise.resolve({ data: match(), error: null });
      },
      then(res, rej) { return q._run().then(res, rej); },
    };
    return q;
  };
  const sb = {
    from, rpc: require("./atomic-rpc-stub")(T,listeners),
    channel() { const c = { on(ev, cfg, fn) { listeners.push(t => { if (t === cfg.table) fn(); }); return c; }, subscribe() { return c; } }; return c; },
    auth: {
      getSession: async () => ({ data: { session: { user: { id: 'u-1', email: 'michele@gardenerandson.com' } } } }),
      onAuthStateChange() {}, signInWithOtp: async () => ({ error: null }), signOut: async () => ({ error: null }),
    },
  };

  const html = fs.readFileSync(path + 'index.html', 'utf8')
    .replace(/<script src="https:\/\/cdn[^"]*"><\/script>/, '')
    .replace('<script src="config.js"></script>', '')
    .replace(/<script src="backend\.js(?:\?[^"\s]*)?"><\/script>/, '<script>' + fs.readFileSync(path + 'backend.js', 'utf8') + '</script>');

  const store = {};
  if (savedStudio) store['gs-studio'] = savedStudio;

  const dom = new JSDOM(html, {
    runScripts: 'dangerously', pretendToBeVisual: true, url: 'https://counter.gardenerandson.com/',
    beforeParse(w) {
      w.GS_CONFIG = {
        SUPABASE_URL: 'x', SUPABASE_ANON_KEY: 'y', REQUIRE_SIGN_IN: true,
        STUDIOS: [{ id: 'hawthorn', name: 'Hawthorn', addr: '140 Auburn Road' }],
        PAST_STUDIOS: [{ id: 'mont-albert', name: 'Mont Albert', addr: '2 Churchill Street', closed: '2026-12' }],
      };
      w.supabase = { createClient: () => sb };
      w.crypto = { randomUUID: () => 'id' + Math.random().toString(36).slice(2) };
      Object.defineProperty(w, 'localStorage', {
        value: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } },
      });
      w.confirm = () => true; w.prompt = () => '3';
      w.onerror = (m, s, l, c, e) => console.log('ONERROR', m, e && e.stack && e.stack.split('\n')[1]);
    },
  });
  return { dom, d: dom.window.document, W: dom.window, T, store };
}

const wait = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  try {
    // --- a fresh device: no picker, the one studio is chosen for it ---
    {
      const { d, store } = boot();
      await wait(400);
      assert.equal(d.querySelector('[data-studio]'), null, 'a single studio should not ask which one');
      assert.match(d.querySelector('h1').textContent, /Who's buying/);
      assert.equal(store['gs-studio'], 'hawthorn');
      assert.ok(!d.getElementById('changeStudio'), 'nothing to change between');
      console.log('1 fresh device goes straight to the counter, set to Hawthorn');
    }

    // --- the iPad that was set to Mont Albert ---
    {
      const { d, store } = boot({ savedStudio: 'mont-albert' });
      await wait(400);
      assert.equal(store['gs-studio'], 'hawthorn', 'a closed studio should move to the open one');
      assert.match(d.querySelector('h1').textContent, /Who's buying/);
      console.log('2 device saved to the closed studio moves itself to Hawthorn');
    }

    // --- old sales keep the closed studio's name ---
    {
      const { d } = boot();
      await wait(400);
      d.querySelector('[data-view="log"]').click(); await wait(60);
      const chips = [...d.querySelectorAll('[data-f]')].map(b => b.textContent);
      d.querySelector('[data-f="all"]').click(); await wait(60);
      const text = d.getElementById('app').textContent;
      assert.ok(!/—\s*·/.test(text), 'a closed studio should never render as a dash');
      assert.ok(/Mont Albert/.test(text), 'the closed studio still names itself on old sales');
      console.log('3 old Mont Albert sales still show the studio name:', chips.join(' '));
    }

    // --- stock and items are one screen, and editable ---
    {
      const { d, W, T } = boot();
      await wait(400);
      d.querySelector('[data-view="stock"]').click(); await wait(80);
      assert.equal([...d.querySelectorAll('[data-view]')].some(b => /Items/.test(b.textContent)), false, 'Items should be folded into Stock');
      assert.ok(d.getElementById('itemFind'), 'a 190-item list needs a search box');
      assert.ok(d.getElementById('nAdd'), 'adding an item belongs on the same screen');

      // the adder must sit above the list, not under ~190 rows
      const adder = d.querySelector('details.custom'), head = d.querySelector('.item-head');
      assert.ok(adder && head, 'expected the adder and the column headings');
      assert.ok(adder.compareDocumentPosition(head) & 4, 'the adder must come before the item list');
      assert.equal(adder.hasAttribute('open'), false, 'closed while items match');
      const f0 = d.getElementById('itemFind');
      f0.value = 'zzzz'; f0.dispatchEvent(new W.Event('input')); await wait(80);
      assert.ok(d.querySelector('details.custom').hasAttribute('open'), 'a search matching nothing should open it');
      const f1 = d.getElementById('itemFind');
      f1.value = ''; f1.dispatchEvent(new W.Event('input')); await wait(80);
      console.log('4a add-new-item sits above the list, and opens itself when nothing matches');

      // find, open, edit
      const find = d.getElementById('itemFind');
      find.value = 'wombat'; find.dispatchEvent(new W.Event('input')); await wait(80);
      assert.equal(d.querySelectorAll('[data-open]').length, 1);
      d.querySelector('[data-open]').click(); await wait(80);
      const panel = d.querySelector('.item-edit');
      assert.ok(panel, 'tapping an item opens its editor');
      panel.querySelector('[data-f="name"]').value = 'Wombat, large';
      const price = panel.querySelector('[data-f="price"]');
      price.value = '95';
      price.dispatchEvent(new W.Event('input'));
      assert.match(panel.querySelector('[data-price-preview]').textContent, /\$104\.50/);
      panel.querySelector('[data-f="onHand"]').value = '4';
      panel.querySelector('[data-save]').click(); await wait(250);

      const it = T.items.find(x => x.id === 'i1');
      assert.equal(it.name, 'Wombat, large');
      assert.equal(it.price, 104.50, 'A $95 ex GST edit saves $104.50');
      assert.deepEqual(it.stock, { hawthorn: 4 });
      assert.ok(T.movements.some(m => m.type === 'adjust' && m.after_qty === 4), 'a hand edit to the count is logged');
      console.log('4 item renamed, repriced and counted from one screen:', it.name, it.price, JSON.stringify(it.stock));

      // back in the list, the count has to be on screen without opening anything
      find.value = 'wombat'; find.dispatchEvent(new W.Event('input')); await wait(100);
      const row = d.querySelector('.item-row');
      assert.match(row.textContent.replace(/\s+/g,' '), /001/);
      assert.match(row.querySelector('.c-price').textContent, /\$95\s+ex GST/);
      assert.match(row.querySelector('.c-on').textContent.replace(/\s+/g,' ').trim(), /^4( on hand)?$/);
      console.log('5 the list shows number, price and on-hand without opening the item');
    }

    // $25.02 incl GST displays as $22.75 ex GST. Reapplying 10% to that
    // rounded display price would incorrectly change the saved amount to $25.03.
    {
      const { d, T } = boot();
      await wait(400);
      d.querySelector('[data-view="stock"]').click(); await wait(80);
      d.querySelector('[data-open="i2"]').click(); await wait(80);
      const panel = d.querySelector('.item-edit');
      assert.equal(panel.querySelector('[data-f="price"]').value, '22.75');
      assert.match(panel.querySelector('[data-price-preview]').textContent, /\$25\.02/);
      panel.querySelector('[data-f="name"]').value = 'Tube stock, small';
      panel.querySelector('[data-save]').click(); await wait(200);
      const item = T.items.find(x => x.id === 'i2');
      assert.equal(item.name, 'Tube stock, small');
      assert.equal(item.price, 25.02, 'A name-only edit preserves the exact historical price');
    }

    // --- a duplicate tag number is refused ---
    {
      const { d, W, T } = boot();
      await wait(400);
      d.querySelector('[data-view="stock"]').click(); await wait(80);
      d.querySelectorAll('[data-open]')[0].click(); await wait(80);
      const panel = d.querySelector('.item-edit');
      panel.querySelector('[data-f="sku"]').value = '002';   // already taken by Tube stock
      panel.querySelector('[data-save]').click(); await wait(200);
      assert.equal(T.items.find(x => x.id === 'i1').sku, '001', 'the number should not have changed');
      console.log('6 a tag number already in use is refused');
    }

    console.log('\nsingle-studio: all checks passed');
  } catch (e) {
    process.exitCode = 1;
    console.error('TEST ERR', e.message, e.stack.split('\n')[1]);
  }
})();
