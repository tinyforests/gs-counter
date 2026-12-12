const fs=require('node:fs');
const path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const root=path.join(__dirname,'..');
const migration=path.join(root,'supabase/migrations/20261209005021_atomic_counter_inventory.sql');
async function database(){
  const db=new PGlite();
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
    create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid $$;
    create function auth.role() returns text language sql stable as $$ select auth.jwt()->>'role' $$;
    grant usage on schema auth to anon,authenticated,service_role;
    create publication supabase_realtime;`);
  await db.exec(fs.readFileSync(path.join(root,'schema.sql'),'utf8'));
  await db.exec(`grant usage on schema public to anon,authenticated,service_role;
    grant all on all tables in schema public to authenticated,service_role;
    insert into public.stewards(email,name) values('steward@example.test','Example');`);
  await db.exec(fs.readFileSync(migration,'utf8'));
  return db;
}
async function steward(db,email='steward@example.test'){
  await db.exec('reset role; set role authenticated');
  await db.query("select set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:'00000000-0000-4000-8000-000000000099',email,role:'authenticated'})]);
}
module.exports={database,steward,migration};
