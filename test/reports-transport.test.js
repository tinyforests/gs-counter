const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { JSDOM } = require('jsdom');

const source = fs.readFileSync(path.join(__dirname, '../backend.js'), 'utf8');
const fields = {
  sales: 'id,created_ms,day,studio,customer_name,lines,total,item_count,method,note,voided',
  visits: 'id,at_ms,day,studio',
  notes: 'id,at_ms,day,studio,body,kind,done,steward_email',
};
const day = '2026-12-13';
const selection = {from: day, to: day, studio: 'all'};
const timestamp = Date.parse('2026-12-13T01:00:00Z');
const uuid = n => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
function row(table, n, extra={}) {
  const common = {id: uuid(n), day, studio: 'hawthorn'};
  if (table === 'sales') return {...common, created_ms: timestamp, customer_name: 'Walk-in',
    lines: [{itemId: uuid(99999), name: 'Book', price: 11, qty: 1}], total: '11.00', item_count: 1,
    method: 'card', note: null, voided: false, ...extra};
  if (table === 'visits') return {...common, at_ms: timestamp, ...extra};
  return {...common, at_ms: timestamp, body: 'Restock shelf', kind: 'request', done: false,
    steward_email: 'steward@example.test', ...extra};
}
async function fixture(t, options={}) {
  const calls = [], pageCounts = {}, writes = [];
  const records = {sales: [], visits: [], notes: [], ...options.records};
  const client = {
    from(table) {
      const call = {table, filters: []};
      const query = {
        select(value) {call.select = value; return query;},
        order(key, value) {call.order = {key, ...value}; return query;},
        limit(value) {call.limit = value; return query;},
        maybeSingle: async () => ({data: {name: 'Test steward', role: 'steward'}, error: null}),
        then(resolve, reject) {
          return Promise.resolve().then(async () => {
            calls.push(structuredClone(call));
            if (call.select === '*') return {data: options.cacheRows || [], error: null};
            assert.equal(call.select, fields[table], 'Use only the fixed reports projection');
            assert.deepEqual(call.order, {key: 'id', ascending: true});
            let data = [...records[table]].filter(item => call.filters.every(({op, key, value}) => {
              if (op === 'eq') return item[key] === value;
              if (op === 'gt') return item[key] > value;
              if (op === 'gte') return item[key] >= value;
              if (op === 'lt') return item[key] < value;
              if (op === 'lte') return item[key] <= value;
              throw Error('Unexpected query operator');
            })).sort((a, b) => a.id.localeCompare(b.id))
              .slice(0, Math.min(call.limit, options.serverCap || 1000));
            // Actual PostgREST returns only selected fields. Privacy tests can
            // inject unexpected columns afterwards to test the adapter too.
            data = data.map(item => Object.fromEntries(call.select.split(',').map(key => [key, item[key]])));
            const page = pageCounts[table] = (pageCounts[table] || 0) + 1;
            const result = {data, error: null};
            return options.response ? options.response(table, page, result, call) : result;
          }).then(resolve, reject);
        },
      };
      for (const op of ['eq', 'gt', 'gte', 'lt', 'lte']) query[op] = (key, value) => {
        call.filters.push({op, key, value}); return query;
      };
      for (const op of ['insert', 'update', 'upsert', 'delete']) query[op] = () => {
        writes.push(op); throw Error('Reports must never write');
      };
      return query;
    },
    rpc() {writes.push('rpc'); throw Error('Reports need no RPC');},
    channel() {const channel={on: () => channel, subscribe: () => channel}; return channel;},
    auth: {getSession: async () => ({data: {session: {user: {id: uuid(100), email: 'steward@example.test'}}}}),
      onAuthStateChange() {}},
  };
  const dom = new JSDOM('<body></body>', {runScripts: 'outside-only', url: 'https://counter.example.test/'});
  t.after(() => dom.window.close());
  const w = dom.window;
  w.GS_CONFIG = {SUPABASE_URL: 'https://reports.example.supabase.co', SUPABASE_ANON_KEY: 'public',
    REQUIRE_SIGN_IN: !options.openMode};
  w.supabase = {createClient: () => client};
  w.eval(source);
  const db = await w.claude.use('db');
  return {db, calls, writes, records, pageCounts};
}
const plain = value => JSON.parse(JSON.stringify(value));

test('loads all three tables beyond old caps and a smaller server page cap', async t => {
  const records = Object.fromEntries([['sales',1107],['visits',1203],['notes',703]]
    .map(([table, count]) => [table, Array.from({length: count}, (_, n) => row(table, n+1))]));
  const f = await fixture(t, {records, serverCap: 137});
  const report = await f.db.getReports(selection);
  for (const table of Object.keys(records)) {
    assert.equal(report[table].length, records[table].length);
    assert.equal(new Set(report[table].map(r => r.id)).size, records[table].length);
    assert.equal(f.pageCounts[table], Math.ceil(records[table].length / 137) + 1, 'Only an empty page ends pagination');
    const calls = f.calls.filter(c => c.table === table);
    assert.equal(calls[0].filters.some(p => p.op === 'gt'), false);
    calls.slice(1).forEach((call, i) => {
      const previousLast = records[table][Math.min((i+1)*137, records[table].length)-1].id;
      assert.deepEqual(call.filters.find(p => p.op === 'gt'), {op: 'gt', key: 'id', value: previousLast});
    });
  }
  assert.equal(report.sales[0].total, 11);
  assert.equal(report.sales[0].createdAt, timestamp);
  assert.equal(report.notes[0].stewardEmail, 'steward@example.test');
  assert.deepEqual(f.writes, []);
});

test('uses inclusive recorded days for visits/notes and exact studio filters on every page', async t => {
  const records = {};
  for (const table of ['sales', 'visits', 'notes']) records[table] = [
    row(table, 1), row(table, 2, {studio: 'mont-albert'}),
    row(table, 3, {day: '2026-12-12', created_ms: timestamp-86400000}),
    row(table, 4, {day: '2026-12-14', created_ms: timestamp+86400000}),
  ];
  const f = await fixture(t, {records, serverCap: 1});
  const report = await f.db.getReports({...selection, studio: 'hawthorn'});
  for (const table of Object.keys(records)) {
    assert.deepEqual(Array.from(report[table], r => r.id), [uuid(1)]);
    for (const call of f.calls.filter(c => c.table === table)) {
      assert.deepEqual(call.filters.find(p => p.op === 'eq'), {op: 'eq', key: 'studio', value: 'hawthorn'});
      if (table !== 'sales') {
        assert.deepEqual(call.filters.find(p => p.op === 'gte'), {op: 'gte', key: 'day', value: day});
        assert.deepEqual(call.filters.find(p => p.op === 'lte'), {op: 'lte', key: 'day', value: day});
      }
    }
  }
});

test('sales include nullable/incorrect legacy day and use Melbourne DST midnight boundaries', async t => {
  const f = await fixture(t);
  for (const [businessDay, start, end, hours] of [
    ['2026-10-04', '2026-10-03T14:00:00Z', '2026-10-04T13:00:00Z', 23],
    ['2026-04-05', '2026-04-04T13:00:00Z', '2026-04-05T14:00:00Z', 25],
    ['2024-02-29', '2024-02-28T13:00:00Z', '2024-02-29T13:00:00Z', 24],
  ]) {
    const from = Date.parse(start), to = Date.parse(end);
    f.records.sales = [row('sales', 1, {created_ms: from-1}), row('sales', 2, {created_ms: from, day: null}),
      row('sales', 3, {created_ms: to-1, day: '1999-01-01'}), row('sales', 4, {created_ms: to})];
    const report = await f.db.getReports({from: businessDay, to: businessDay});
    assert.deepEqual(Array.from(report.sales, r => r.id), [uuid(2), uuid(3)]);
    assert.deepEqual(Array.from(report.sales, r => r.day), [businessDay, businessDay]);
    const call = f.calls.filter(c => c.table === 'sales').at(-1);
    assert.deepEqual(call.filters.find(p => p.op === 'gte'), {op: 'gte', key: 'created_ms', value: from});
    assert.deepEqual(call.filters.find(p => p.op === 'lt'), {op: 'lt', key: 'created_ms', value: to});
    assert.equal((to-from)/3600000, hours);
    assert.equal(call.filters.some(p => p.key === 'day'), false);
  }
});

test('validates real calendar dates and identifiers before any report query', async t => {
  const f = await fixture(t);
  for (const value of [null, [], {}, {from:'2026-02-29',to:day}, {from:'2024-02-30',to:day},
    {from:'2026-13-01',to:day}, {from:'0000-01-01',to:day}, {from:'2026-2-01',to:day},
    {from:day,to:'2026-12-12'}, {...selection,studio:'a'.repeat(65)}, {...selection,studio:'hawthorn,all'},
    {...selection,studio:''}, {...selection,studio:null}, {...selection,from:123}]) {
    await assert.rejects(() => f.db.getReports(value), error => error.code === 'invalid_argument');
  }
  assert.equal(f.calls.length, 0);
  for (const date of ['0001-01-01', '2000-02-29', '9999-12-31']) {
    const report = await f.db.getReports({from:date,to:date});
    assert.deepEqual(plain(report), {sales:[],visits:[],notes:[]});
  }
});

test('requires authenticated steward access even when legacy open mode is configured', async t => {
  const f = await fixture(t, {openMode: true});
  await assert.rejects(() => f.db.getReports(selection), error => error.code === 'invalid_argument');
  assert.equal(f.calls.length, 0);
});

test('does not request or return customer contact fields, and preserves toDoc nullable mapping', async t => {
  const f = await fixture(t, {records:{sales:[row('sales',1)],notes:[row('notes',1,{studio:null,steward_email:null})]},
    response(table, page, result) {
      if(table === 'sales') result.data.forEach(r => Object.assign(r, {email:'private@example.test',phone:'private',steward_email:'omit@example.test'}));
      return result;
    }});
  const report = await f.db.getReports(selection);
  assert.deepEqual(Object.keys(report.sales[0]).sort(), ['id','createdAt','day','studio','customerName','lines','itemCount','total','method','voided'].sort());
  assert.equal(JSON.stringify(report).includes('private'), false);
  assert.equal(Object.hasOwn(report.notes[0], 'studio'), false);
  assert.equal(Object.hasOwn(report.notes[0], 'stewardEmail'), false);
  assert.equal(f.calls.some(c => c.select.includes('phone') || c.select.split(',').includes('email')), false);
});

test('later page errors reject the whole report rather than returning partial records', async t => {
  for (const failingTable of ['sales','visits','notes']) {
    const f = await fixture(t, {serverCap:1, records:{[failingTable]:[row(failingTable,1),row(failingTable,2)]},
      response(table, page, result) {
        return table === failingTable && page === 2 ? {data:null,error:{message:'Permission denied',code:'42501'}} : result;
      }});
    await assert.rejects(() => f.db.getReports(selection), error => error.databaseCode === '42501');
    assert.equal(f.pageCounts[failingTable], 2);
    assert.deepEqual(f.writes, []);
  }
});

test('transport failures and malformed pages reject instead of producing an empty report', async t => {
  for (const invalid of [undefined, {}, {data:null,error:null}, {data:{},error:null}, {data:[null],error:null}]) {
    const f = await fixture(t, {response: (table, page, result) => table === 'notes' ? invalid : result});
    await assert.rejects(() => f.db.getReports(selection), error => error.code === 'unavailable');
  }
  const f = await fixture(t, {response(table, page, result) {if(table === 'visits')throw Error('Network failed'); return result;}});
  await assert.rejects(() => f.db.getReports(selection), error => error.code === 'unavailable');
});

test('repeated, reversed, malformed or out-of-range rows never silently pass', async t => {
  const invalidPages = [
    [row('sales',2),row('sales',1)], [row('sales',1),row('sales',1)],
    [row('sales',1,{id:'not-a-uuid'})], [row('sales',1,{created_ms:'invalid'})],
    [row('sales',1,{created_ms:timestamp+86400000})], [row('sales',1,{total:'not-a-number'})],
    [row('sales',1,{lines:null})], [row('sales',1,{voided:undefined})],
  ];
  for (const data of invalidPages) {
    const f = await fixture(t, {response:(table,page,result) => table === 'sales' ? {data,error:null} : result});
    await assert.rejects(() => f.db.getReports(selection), error => error.code === 'unavailable');
  }
  const f = await fixture(t, {response:(table,page,result) => table === 'sales' ? {data:[row('sales',1)],error:null} : result});
  await assert.rejects(() => f.db.getReports(selection), error => error.code === 'unavailable');
  assert.equal(f.pageCounts.sales, 2, 'A repeated cursor page fails without looping forever');
});

test('reports do not replace or notify the live cache', async t => {
  const f = await fixture(t, {cacheRows:[row('sales',99)], records:{sales:[row('sales',1),row('sales',2)]}});
  const snapshots = [];
  await new Promise(resolve => f.db.collection('sales').onSnapshot(snapshot => {
    snapshots.push(snapshot.docs.map(doc => doc.id)); resolve();
  }));
  assert.deepEqual(plain(snapshots), [[uuid(99)]]);
  const report = await f.db.getReports(selection);
  assert.equal(report.sales.length, 2);
  assert.deepEqual(plain(snapshots), [[uuid(99)]], 'Reports never publish to live subscriptions');
  assert.equal(f.calls.filter(call => call.select === '*').length, 1, 'Reports never refresh live tables');
  assert.deepEqual(f.writes, []);
});
