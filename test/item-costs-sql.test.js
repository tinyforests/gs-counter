const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {database,steward}=require('./atomic-test-database');
const migration=fs.readFileSync(path.join(__dirname,'../supabase/migrations/20261214083707_counter_item_costs.sql'),'utf8');
const item='00000000-0000-4000-8000-000000000001',second='00000000-0000-4000-8000-000000000002';
test('real PostgreSQL policies restrict costs to authenticated admins, including raw queries',async()=>{
  const db=await database();
  try{
    // Apply after the fixture's intentionally broad legacy grants, twice.
    await db.exec(migration);await db.exec(migration);
    await db.exec("insert into stewards(email,name,role) values('admin@example.test','Test admin','admin')");
    await db.query("insert into items(id,name,price) values($1,'Synthetic item',110),($2,'Second synthetic item',22)",[item,second]);
    await steward(db,'admin@example.test');
    assert.equal((await db.query('select public.is_admin() as allowed')).rows[0].allowed,true);
    await db.query('insert into item_costs(id,unit_cost) values($1,40)',[item]);
    await db.query('update item_costs set unit_cost=0 where id=$1',[item]);
    assert.equal(Number((await db.query('select unit_cost from item_costs where id=$1',[item])).rows[0].unit_cost),0);
    await assert.rejects(()=>db.query('update item_costs set unit_cost=-1 where id=$1',[item]),/check constraint/);
    await assert.rejects(()=>db.query("update item_costs set unit_cost='NaN' where id=$1",[item]),/check constraint/);
    await assert.rejects(()=>db.query('delete from item_costs where id=$1',[item]),/permission denied/);
    await steward(db);
    assert.equal((await db.query('select public.is_admin() as allowed')).rows[0].allowed,false);
    assert.deepEqual((await db.query('select * from item_costs')).rows,[]);
    assert.deepEqual((await db.query('update item_costs set unit_cost=99 where id=$1 returning *',[item])).rows,[]);
    await assert.rejects(()=>db.query('insert into item_costs(id,unit_cost) values($1,1)',[second]),/row-level security/);
    await steward(db,'outsider@example.test');assert.deepEqual((await db.query('select * from item_costs')).rows,[]);
    // A claimed admin email without an authenticated subject is insufficient.
    await db.query("select set_config('request.jwt.claims',$1,false)",[JSON.stringify({email:'admin@example.test',role:'authenticated'})]);
    assert.equal((await db.query('select public.is_admin() as allowed')).rows[0].allowed,false);
    assert.deepEqual((await db.query('select * from item_costs')).rows,[]);
    await db.exec('reset role; set role anon');
    await assert.rejects(()=>db.query('select * from item_costs'),/permission denied/);
    await assert.rejects(()=>db.query('select public.is_admin()'),/permission denied/);
    await db.exec("reset role; update stewards set role='steward' where email='admin@example.test'");
    await steward(db,'admin@example.test');assert.deepEqual((await db.query('select * from item_costs')).rows,[]);
    await db.exec('reset role');
    const cols=(await db.query("select column_name from information_schema.columns where table_schema='public' and table_name='sales'")).rows.map(r=>r.column_name);
    assert.equal(cols.some(c=>/cost/.test(c)),false);
  }finally{await db.close()}
});
