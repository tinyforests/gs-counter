// Exercise the signed-in Counter adapter. The only server is the in-memory
// client below, including the item refresh after a confirmed RPC.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const backend = fs.readFileSync(path.join(__dirname, '../backend.js'), 'utf8');
const item = { name: 'Brass planter', price: 125.45, sku: '007', category: 'objects' };
const uuid = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i;
const confirmed = args => ({ id: args.p_id, category: args.p_category, published: true });
const success = args => ({ status: 200, data: confirmed(args), error: null });

async function fixture(t, reply = success) {
  const calls = [], reads = [], writes = [];
  const client = {
    auth: {
      getSession: async () => ({data: {session: {user: {id:'steward', email:'test@example.test'}}}}),
      onAuthStateChange() {},
    },
    from(table) {
      const query = {
        select() { return this; },
        eq() { return this; },
        order() { return this; },
        async maybeSingle() {
          assert.equal(table, 'stewards');
          return {data: {name:'Test steward', role:'steward'}};
        },
        async range() {
          reads.push({table, afterCall: calls.length});
          return {data: [], error: null};
        },
      };
      for (const action of ['insert', 'upsert', 'delete', 'update']) {
        query[action] = () => {
          writes.push({table, action});
          throw new Error('Direct table write');
        };
      }
      return query;
    },
    async rpc(name, args) {
      calls.push({name, args:structuredClone(args)});
      return reply(args, calls.length);
    },
  };
  const dom = new JSDOM('<body></body>', {runScripts:'outside-only', url:'https://counter.example.test/'});
  const w = dom.window;
  t.after(() => {
    w.close();
    assert.deepEqual(writes, [], 'Create the item and listing in one RPC only');
    for (const call of calls) assert.equal(call.name, 'counter_create_shop_item');
  });
  w.GS_CONFIG = {SUPABASE_URL:'https://db.example.test', SUPABASE_ANON_KEY:'public', REQUIRE_SIGN_IN:true};
  w.supabase = {createClient:() => client};
  w.eval(backend);
  const db = await w.claude.use('db');
  assert.equal(typeof db.createShopItem, 'function');
  return {db, calls, reads};
}

test('new shop items send exact dollar amounts and padded tags, then refresh Stock', async t => {
  const {db, calls, reads} = await fixture(t);
  const ids = new Set();
  for (const input of [item,
    {name:'  Garden design  ', price:29.99, sku:'008', category:'books'},
    {name:'Trowel', price:45, sku:'009', category:'tools'},
  ]) {
    const result = await db.createShopItem({...input});
    assert.match(result.id, uuid);
    assert.deepEqual(structuredClone(result), {id:result.id});
    assert.equal(ids.has(result.id), false, 'Each item has its own operation ID');
    ids.add(result.id);
    assert.equal(calls.length, ids.size);
    assert.deepEqual(calls.at(-1).args, {
      p_id:result.id, p_name:input.name.trim(), p_sku:input.sku,
      p_price:input.price, p_category:input.category,
    });
    assert.equal(reads.length, ids.size);
    assert.deepEqual(reads.at(-1), {table:'items', afterCall:ids.size});
  }
});

test('invalid prices, tags, names and categories never reach Supabase', async t => {
  const {db, calls, reads} = await fixture(t);
  for (const patch of [
    {name:''}, {name:'   '}, {name:'x'.repeat(201)}, {category:''}, {category:'plants'}, {category:'other'},
    {sku:7}, {sku:'000'}, {sku:'1'}, {sku:'ABC'}, {sku:'12345678901'},
    {price:0}, {price:-1}, {price:12.345}, {price:NaN}, {price:Infinity}, {price:null}, {price:'12'}, {price:1e8},
  ]) {
    await assert.rejects(() => db.createShopItem({...item, ...patch}), JSON.stringify(patch));
  }
  assert.deepEqual(calls, []);
  assert.deepEqual(reads, []);
});

test('only a confirmed publication of the requested item and category can succeed', async t => {
  const responses = [
    () => null, () => undefined, () => ({}),
    args => ({...confirmed(args), id:'11111111-1111-4111-8111-111111111111'}),
    args => ({...confirmed(args), category:'tools'}),
    args => ({...confirmed(args), published:false}),
    args => ({id:args.p_id, category:args.p_category}),
    args => ({...confirmed(args), published:'true'}),
  ];
  const {db, calls} = await fixture(t, (args, n) => ({status:200, error:null, data:responses[n-1](args)}));
  for (const [i] of responses.entries()) {
    await assert.rejects(() => db.createShopItem({...item}), 'Unverified response '+i);
    assert.equal(calls.length, i+1, 'A malformed acknowledgement cannot create another item');
  }
});

test('a lost response retries the same item and refreshes only once', async t => {
  const committed = new Map();
  const {db, calls, reads} = await fixture(t, (args, n) => {
    if (!committed.has(args.p_id)) committed.set(args.p_id, success(args));
    if (n === 1) throw new Error('Connection lost after commit');
    return committed.get(args.p_id);
  });
  const result = await db.createShopItem({...item});
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], calls[1]);
  assert.equal(result.id, calls[0].args.p_id);
  assert.equal(committed.size, 1);
  assert.deepEqual(reads, [{table:'items', afterCall:2}]);
});

test('duplicate tags fail without a retry or a Counter-only fallback', async t => {
  const {db, calls, reads} = await fixture(t, () => ({
    status:409, data:null, error:{code:'23505', message:'Tag already used'},
  }));
  await assert.rejects(() => db.createShopItem({...item}),
    err => err.databaseCode === '23505' && err.code !== 'unavailable');
  assert.equal(calls.length, 1);
  assert.deepEqual(reads, []);
});
