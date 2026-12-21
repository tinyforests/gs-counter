const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM, VirtualConsole } = require('jsdom');
const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

// Exercise the real application and adapter against a PostgREST-style server
// cap. A select without explicit pagination returns at most 1,000 records.
const scope = { window: {} };
vm.runInNewContext(read('plant-species.js'), scope);
const catalogue = JSON.parse(JSON.stringify(scope.window.GS_PLANT_SPECIES));
assert.equal(catalogue.plants.length, 340);
const legacy = Array.from({ length: 388 }, (_, index) => ({
  id: 'legacy-' + String(index).padStart(4, '0'),
  sku: String(index + 1).padStart(5, '0'),
  name: 'Existing studio item ' + (index + 1), price: 10,
  low_at: 0, archived: index < 3,
  stock: index === 3 ? { hawthorn: 7 } : {}, store_products: null,
}));
// A left embed can return a singular object or a singleton array. No image,
// title convention or publication flag is required to identify these books.
const listing = (index, category) => ({ item_id: legacy[index].id, category });
legacy[3].store_products = listing(3, 'books');
legacy[4].store_products = [listing(4, 'books')];
legacy[5].name = 'Book stand';
legacy[5].store_products = listing(5, 'objects');
legacy[6].store_products = [listing(6, 'tools')];
legacy[7].store_products = [];
delete legacy[9].store_products;
legacy[10].store_products = listing(10, 'other');
legacy[11].store_products = listing(3, 'books');
legacy[12].store_products = [listing(12, 'books'), listing(12, 'objects')];
legacy[13].store_products = {};
const plants = catalogue.plants.flatMap((plant, index) => catalogue.formats.map((format, formatIndex) => ({
  id: 'plant-' + String(index).padStart(4, '0') + '-' + format.id,
  sku: String(389 + index * 2 + formatIndex).padStart(5, '0'),
  // Do not put common names into the item label: the search must resolve
  // Kangaroo Grass through the real botanical catalogue.
  name: plant.scientificName + ' · ' + format.label,
  scientific_name: plant.scientificName, plant_size: format.id,
  price: String(format.price), low_at: 0, archived: false, stock: {}, store_products: null,
})));
assert.equal(plants.length, 680);
const tables = {
  stewards: [{ email: 'steward@example.test', name: 'Test steward', role: 'steward' }],
  items: [...legacy, ...plants].reverse(),
  sales: [], movements: [], customers: [], daily_history: [], visits: [], notes: [], plant_online_orders: [],
};
const reads = [], writes = [], errors = [], warnings = [];
let failSecondPage = false;

function from(table) {
  const query = {
    filters: [], orders: [], bounds: null, requestedLimit: 1000,
    select(columns) { query.columns = columns; return query; },
    update(patch) { query.patch = patch; return query; },
    eq(column, value) { query.filters.push(row => row[column] === value); return query; },
    order(column, options = {}) { query.orders.push({ column, ascending: options.ascending !== false }); return query; },
    limit(value) { query.requestedLimit = value; return query; },
    range(start, end) {
      assert(Number.isInteger(start) && Number.isInteger(end) && start >= 0 && end >= start);
      query.bounds = [start, end]; return query;
    },
    maybeSingle() { return query.run().then(result => ({ data: result.data?.[0] || null, error: result.error })); },
    async run() {
      const rows = tables[table].filter(row => query.filters.every(filter => filter(row))).sort((a, b) => {
        for (const order of query.orders) {
          const comparison = String(a[order.column] ?? '').localeCompare(String(b[order.column] ?? ''));
          if (comparison) return order.ascending ? comparison : -comparison;
        }
        return 0;
      });
      const [start, end] = query.bounds || [0, query.requestedLimit - 1];
      if (query.patch) {
        writes.push({ table, ids: rows.map(row => row.id), patch: structuredClone(query.patch) });
        return { data: null, error: null };
      }
      // PostgREST ranges include BOTH endpoints; its server cap still applies.
      const data = rows.slice(start, Math.min(end + 1, start + 1000, start + query.requestedLimit));
      if (table === 'items') {
        reads.push({ range: query.bounds, orders: query.orders, ids: data.map(row => row.id),
          columns: query.columns, filterCount: query.filters.length });
        if (failSecondPage && start >= 500) return { data: null, error: { message: 'Network failed on the second page', code: 'FETCH_ERROR' } };
      }
      return { data: JSON.parse(JSON.stringify(data)), error: null };
    },
    then(resolve, reject) { return query.run().then(resolve, reject); },
  };
  return query;
}
const supabase = {
  from,
  channel() { const channel = { on() { return channel; }, subscribe() { return channel; } }; return channel; },
  auth: {
    getSession: async () => ({ data: { session: { user: { id: 'test-steward', email: 'steward@example.test' } } } }),
    onAuthStateChange() {}, signInWithOtp: async () => ({ error: null }), signOut: async () => ({ error: null }),
  },
};

let html = read('index.html').replace(/<script src="https:\/\/cdn[^"]*"><\/script>/, '')
  .replace('<script src="config.js"></script>', '');
for (const file of ['backend.js', 'plant-species.js', 'plant-picker.js']) {
  const script = new RegExp('<script src="' + file.replace('.', '\\.') + '(?:\\?[^"<>]*)?"></script>');
  html = html.replace(script, () => '<script>' + read(file) + '</script>');
}
const virtualConsole = new VirtualConsole();
virtualConsole.on('jsdomError', error => errors.push(error));
virtualConsole.on('warn', warning => warnings.push(warning));
const dom = new JSDOM(html, {
  runScripts: 'dangerously', pretendToBeVisual: true, url: 'https://counter.gardenerandson.com/', virtualConsole,
  beforeParse(window) {
    window.GS_CONFIG = {
      SUPABASE_URL: 'https://example.invalid', SUPABASE_ANON_KEY: 'fixture', REQUIRE_SIGN_IN: true,
      STUDIOS: [{ id: 'hawthorn', name: 'Hawthorn', addr: '140 Auburn Road' }],
    };
    window.supabase = { createClient: () => supabase };
    window.confirm = () => { throw new Error('This read-only test must not request a mutation'); };
    window.prompt = window.confirm;
    window.addEventListener('error', event => errors.push(event.error || event.message));
  },
});
const window = dom.window, document = window.document;
const stockRows = () => [...document.querySelectorAll('#app .item-row')];
const tick = () => new Promise(resolve => setImmediate(resolve));
async function until(predicate, message) {
  const deadline = Date.now() + 5000;
  while (!predicate() && Date.now() < deadline) await tick();
  assert(predicate(), message);
}
function search(value) {
  const input = document.getElementById('itemFind');
  input.value = value; input.dispatchEvent(new window.Event('input'));
}
function filter(value) {
  const button = document.querySelector('[data-stock-filter="' + value + '"]');
  assert(button, 'Stock exposes the ' + value + ' filter'); button.click();
}

(async () => {
  try {
    await until(() => document.querySelector('[data-view="stock"]') && !/Opening the counter/.test(document.getElementById('app').textContent), 'Counter finishes loading');
    document.querySelector('[data-view="stock"]').click();
    await until(() => stockRows().length === 1065, 'All 1,065 active rows are visible, including records beyond the server cap');
    assert.equal(errors.length, 0, errors.map(error => String(error)).join('\n'));
    assert.equal(tables.items.length, 1068);
    const firstReadIds = reads.flatMap(read => read.ids);
    assert.equal(firstReadIds.length, 1068, 'The backend fetched archived and active rows before app filtering');
    assert.equal(new Set(firstReadIds).size, 1068, 'Inclusive page boundaries neither repeat nor omit records');
    assert.deepEqual(reads.map(read => read.range), [[0, 499], [500, 999], [1000, 1499]]);
    for (const read of reads) {
      assert.equal(read.columns, '*,store_products(item_id,category)', 'Load the category alongside stock without requiring a photo or listing');
      assert.equal(read.filterCount, 0, 'Include unpublished listings, archived stock and Counter-only items');
    }
    for (const read of reads) assert.deepEqual(read.orders, [{ column: 'sku', ascending: true }, { column: 'id', ascending: true }], 'Pagination uses stable ordering');
    assert.equal(document.querySelector('.stats div:first-child b').textContent, '7', 'Unknown plant quantities are excluded from units on hand');
    assert.equal(document.querySelector('.stats div:nth-child(2) b').textContent, '$70', 'Unknown plant quantities do not inflate retail stock value');

    filter('plants');
    assert.equal(stockRows().length, 680, 'All 340 taxa have both plant formats');
    stockRows().forEach(row => assert.match(row.querySelector('.c-on').textContent, /not counted/, 'Catalogue entries do not invent on-hand stock'));
    search('Kangaroo Grass');
    assert.equal(stockRows().length, 2, 'A common-name query finds both formats through the real species catalogue');
    const prices = stockRows().map(row => row.querySelector('.c-price').textContent.replace(/\s+/g, ' ')).sort();
    assert.match(prices[0], /\$22 incl GST/, '14 cm plants show the full price');
    assert.match(prices[1], /\$4\.40 incl GST/, 'Tubestock shows the full price');
    stockRows().forEach(row => assert.match(row.querySelector('.c-name').textContent, /Themeda triandra/));
    search('Themeda triandra'); assert.equal(stockRows().length, 2);
    search('Tubestock'); assert.equal(stockRows().length, 340, 'Format search retains every species');
    const last = plants.filter(plant => plant.scientific_name === 'Xerochrysum spp.');
    assert.equal(last.length, 2);
    last.forEach(plant => assert(firstReadIds.indexOf(plant.id) >= 1000, 'Final species lies beyond the original 1,000-row cap'));
    search('Xerochrysum'); assert.equal(stockRows().length, 2, 'The final species is searchable and rendered');
    search(last[0].sku); assert.equal(stockRows().length, 1, 'Exact SKU search reaches the final page');
    assert.match(stockRows()[0].querySelector('.c-name').textContent, /Xerochrysum spp\./);

    search(''); filter('all');
    assert.equal(stockRows().length, 1065);
    const db = await window.claude.use('db');
    const snapshots = [], refreshErrors = [];
    const unsubscribe = db.collection('items').onSnapshot(snapshot => snapshots.push(snapshot.docs.map(doc => doc.data())), error => refreshErrors.push(error));
    await until(() => snapshots.length === 1, 'An independent subscriber receives the complete cached catalogue');
    assert.equal(snapshots[0].length, 1068);
    const category = row => snapshots.at(-1).find(item => item.id === row.id).shopCategory;
    assert.equal(category(legacy[3]), 'books');
    assert.equal(category(legacy[4]), 'books');
    assert.equal(category(legacy[5]), 'objects', 'The listing takes precedence over the item name');
    assert.equal(category(legacy[6]), 'tools');
    assert.equal(category(legacy[7]), undefined, 'Empty relation means Counter only');
    assert.equal(category(legacy[8]), undefined, 'Null relation means Counter only');
    assert.equal(category(plants.at(-1)), undefined, 'Plant formats remain independent of shop selection');
    for (const row of legacy.slice(9, 14)) assert.equal(category(row), 'unknown', 'Incomplete or ambiguous metadata is not a verified unlisted item');
    failSecondPage = true;
    legacy[3].store_products = listing(3, 'objects');
    legacy[3].name = 'Incomplete refresh must never replace the catalogue';
    const beforeFailure = reads.length;
    await db.collection('items').refresh();
    assert.equal(reads.length - beforeFailure, 2, 'The refresh reaches and fails on its second page');
    assert.equal(refreshErrors.length, 1, 'The subscriber is told the refresh failed');
    assert.equal(snapshots.length, 1, 'A partial catalogue is never published to subscribers');
    assert.equal(category(legacy[3]), 'books', 'A failed page cannot change a book to a different price basis');
    assert.equal(stockRows().length, 1065, 'A failed later page preserves the previous complete visible catalogue');
    assert.doesNotMatch(document.getElementById('app').textContent, /Incomplete refresh must never replace/);
    filter('plants'); search('Xerochrysum');
    assert.equal(stockRows().length, 2, 'Last-page plants remain available after a failed refresh');
    failSecondPage = false;
    delete legacy[3].store_products;
    legacy[4].store_products = { item_id: legacy[4].id };
    legacy[9].store_products = listing(9, 'books');
    await db.collection('items').refresh();
    assert.equal(snapshots.length, 2);
    assert.equal(category(legacy[3]), 'books', 'Omitted metadata preserves a previously identified book');
    assert.equal(category(legacy[4]), 'books', 'An incomplete listing preserves a previously identified book');
    assert.equal(category(legacy[9]), 'books', 'Verified data replaces an unknown category');
    legacy[3].store_products = listing(3, 'tools');
    await db.doc('items/' + legacy[3].id).update({ name: 'Renamed item', shopCategory: 'books', store_products: null });
    assert.deepEqual(writes, [{ table: 'items', ids: [legacy[3].id], patch: { name: 'Renamed item' } }], 'Category metadata is read-only');
    assert.equal(category(legacy[3]), 'tools', 'Only verified metadata can change a listed item category');
    assert(plants.every(plant => Object.keys(plant.stock).length === 0), 'Reading/searching leaves all plant stock quantities untouched');
    assert.equal(errors.length, 0);
    unsubscribe();
    console.log('PASS: capped server pagination loads 1,068 rows / 1,065 active; Plants shows 680 formats; common, botanical, format and SKU search reach the final species; GST prices and unknown counts remain correct; failed later pages preserve the complete catalogue.');
  } catch (error) {
    console.error(error); process.exitCode = 1;
  } finally { dom.window.close(); }
})();
