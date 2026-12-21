const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const root = path.join(__dirname, '..');
const catalogue = require('../data/fmeg-species.json');
const sql = fs.readFileSync(path.join(root, 'scripts/seed-fmeg-plants.sql'), 'utf8');
const migration = fs.readFileSync(path.join(root, 'supabase/migrations/20261208205538_fmeg_plant_identity.sql'), 'utf8');
const legacyId = '00000000-0000-4000-8000-000000000001';
async function database() {
  const db = new PGlite();
  await db.exec(`create table public.items (
    id uuid primary key, name text not null, sku text, price numeric not null default 0,
    low_at numeric not null default 0, stock jsonb not null default '{}', archived boolean not null default false,
    created_ms bigint, created_at timestamptz not null default now()
  ); create unique index items_sku_key on public.items(sku) where sku is not null;`);
  await db.exec(migration);
  return db;
}
async function snapshot(db) { return (await db.query('select * from public.items order by id')).rows; }
async function apply(db) {
  const results = await db.exec(sql);
  const audit = results.find(r => r.rows?.[0]?.catalogue_variants === 680)?.rows[0];
  assert.ok(audit, 'Seed returns its preservation audit');
  assert.equal(audit.preexisting_hash_before, audit.preexisting_hash_after);
  return audit;
}
(async () => {
  const { buildSeedSql, variantId } = await import('../scripts/build-fmeg-plant-seed.mjs');
  assert.equal(sql, buildSeedSql(catalogue), 'Committed SQL exactly matches deterministic builder');
  assert.equal(catalogue.pricesIncludeGst, true);
  assert.deepEqual(catalogue.formats.map(f => [f.id, f.price, f.priceExGst]), [
    ['tubestock', 4.40, 4], ['14cm', 22, 20],
  ]);
  assert.equal(catalogue.formats[0].postage, 13.95, 'Plant price changes leave flat postage unchanged');
  assert.equal(catalogue.formats[0].postageExGst, 12.68);
  assert.equal(new Set(catalogue.plants.flatMap(p => catalogue.formats.map(f => variantId(p.scientificName, f.id)))).size, 680);

  const db = await database();
  try {
    // Legacy products remain unlinked, even when a common name seems to match.
    await db.query(`insert into public.items(id,name,sku,price,stock) values($1,'Bulbine Lily 14cm','001',20,'{"hawthorn":1}'),
      ('00000000-0000-4000-8000-000000000002','Existing item','002',0,'{}')`, [legacyId]);
    const before = await snapshot(db);
    const audit = await apply(db);
    assert.equal(Number(audit.inserted_items), 680);
    const all = await snapshot(db);
    assert.deepEqual(all.filter(r => before.some(b => b.id === r.id)), before);
    const plants = all.filter(r => r.scientific_name);
    assert.equal(plants.length, 680);
    assert.equal(new Set(plants.map(p => p.scientific_name)).size, 340);
    assert.ok(plants.every(p => Object.keys(p.stock).length === 0 && !p.archived));
    assert.equal(plants.filter(p => p.plant_size === 'tubestock' && Number(p.price) === 4.40).length, 340);
    assert.equal(plants.filter(p => p.plant_size === '14cm' && Number(p.price) === 22).length, 340);
    assert.equal(Math.min(...plants.map(p => Number(p.sku))), 3);
    assert.equal(Math.max(...plants.map(p => Number(p.sku))), 682);
    assert.equal(new Set(plants.map(p => p.sku)).size, 680);
    // Reruns preserve later staff prices/counts and do not undo an archive.
    await db.query('update public.items set price=19.5,stock=\'{"hawthorn":4}\',archived=true where id=$1', [plants[0].id]);
    const adjusted = await snapshot(db);
    assert.equal(Number((await apply(db)).inserted_items), 0);
    assert.deepEqual(await snapshot(db), adjusted);
  } finally { await db.close(); }

  const duplicates = await database();
  try {
    const a = catalogue.plants[0].scientificName, b = catalogue.plants[1].scientificName;
    await duplicates.query(`insert into public.items(id,name,sku,price,stock,scientific_name,plant_size,archived) values
      ($1,'Existing botanical item','010',19.5,'{"hawthorn":7}',$2,' TUBESTOCK ',false),
      ('00000000-0000-4000-8000-000000000002','Archived botanical item','999',12,'{"hawthorn":2}',$3,'14cm',true)`,
    [legacyId, a.toUpperCase(), b]);
    const before = await snapshot(duplicates);
    assert.equal(Number((await apply(duplicates)).inserted_items), 678);
    const all = await snapshot(duplicates);
    assert.deepEqual(all.filter(r => before.some(b => b.id === r.id)), before);
    const newRows = all.filter(r => !before.some(b => b.id === r.id));
    assert.equal(Math.min(...newRows.map(r => Number(r.sku))), 1000, 'Archived numeric tags remain reserved; four-digit tags are not truncated');
    assert.equal(new Set(newRows.map(r => r.sku)).size, 678);
  } finally { await duplicates.close(); }

  const collision = await database();
  try {
    await collision.query('insert into public.items(id,name,price) values($1,\'Unrelated item\',12)', [variantId(catalogue.plants[0].scientificName, 'tubestock')]);
    const before = await snapshot(collision);
    await assert.rejects(() => collision.exec(sql), /UUID collision/);
    await collision.exec('rollback;');
    assert.deepEqual(await snapshot(collision), before);
  } finally { await collision.close(); }

  const trigger = await database();
  try {
    await trigger.query('insert into public.items(id,name,price) values($1,\'Preserve me\',12)', [legacyId]);
    await trigger.exec(`create function mutate_legacy() returns trigger language plpgsql as $$ begin
      update public.items set price=99 where id='${legacyId}'; return new; end $$;
      create trigger unexpected_effect after insert on public.items for each row execute function mutate_legacy();`);
    const before = await snapshot(trigger);
    await assert.rejects(() => trigger.exec(sql), /changed a pre-existing item/);
    await trigger.exec('rollback;');
    assert.deepEqual(await snapshot(trigger), before, 'Audit failure rolls back the entire seed');
  } finally { await trigger.close(); }
  console.log('PASS plant seed: 680 variants, preserved inventory, idempotency, duplicate/archive/tag handling and rollback guards.');
})().catch(e => { console.error(e); process.exitCode = 1; });
