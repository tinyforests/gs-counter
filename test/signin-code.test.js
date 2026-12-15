// Code sign-in: email → "Email me a code" → code screen → verifyOtp → gate closes.
const assert = require('node:assert/strict');
const {JSDOM}=require('jsdom');const fs=require('fs');const path=require('path').join(__dirname,'..')+'/';
const calls=[];let listener=null;
const steward={email:'natasha@gardenerandson.com',role:'admin',name:'Natasha'};
const from=table=>{const q={_f:[],select(){return q;},order(){return q;},limit(){return q;},range(){return q;},eq(c,v){q._f.push(r=>String(r[c])===String(v));return q;},
  maybeSingle(){return Promise.resolve({data:table==='stewards'&&q._f.every(f=>f(steward))?steward:null,error:null});},
  insert(){return q;},update(){return q;},then(res){return Promise.resolve({data:[],error:null}).then(res);}};return q;};
const session={user:{id:'u1',email:'natasha@gardenerandson.com'}};
const sbClient={from,rpc:async()=>({data:null,error:null}),channel(){const c={on(){return c;},subscribe(){return c;}};return c;},
  auth:{getSession:async()=>({data:{session:null}}),onAuthStateChange(fn){listener=fn;},
    signInWithOtp:async a=>{calls.push(['otp',a.email]);return{error:null};},
    verifyOtp:async a=>{calls.push(['verify',a.email,a.token,a.type]);
      if(a.token!=='12345678')return{data:{},error:{message:'Token has expired or is invalid'}};
      setTimeout(()=>listener('SIGNED_IN',session),0);return{data:{session},error:null};},
    signOut:async()=>({error:null})}};
const html=fs.readFileSync(path+'index.html','utf8').replace(/<script src="https:\/\/cdn[^"]*"><\/script>/,'').replace('<script src="config.js"></script>','')
  .replace(/<script src="backend\.js(?:\?[^"\s]*)?"><\/script>/,'<script>'+fs.readFileSync(path+'backend.js','utf8')+'</script>');
const dom=new JSDOM(html,{runScripts:'dangerously',pretendToBeVisual:true,url:'https://counter.gardenerandson.com/',beforeParse(w){
  w.GS_CONFIG={SUPABASE_URL:'x',SUPABASE_ANON_KEY:'y',REQUIRE_SIGN_IN:true,STUDIOS:[{id:'hawthorn',name:'Hawthorn',addr:'140 Auburn Road'}]};
  w.supabase={createClient:()=>sbClient}; w.crypto={randomUUID:()=>'id'+Math.random()};
}});
const d=dom.window.document, wait=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
  await wait(100);
  assert.equal(d.querySelector('#gsGate h1').textContent,'The counter.');
  d.getElementById('gsEmail').value=' Natasha@GardenerAndSon.com ';
  d.getElementById('gsSend').click(); await wait(50);
  assert.deepEqual(calls[0],['otp','natasha@gardenerandson.com']);
  assert.equal(d.querySelector('#gsGate h1').textContent,'Check your email.');
  d.getElementById('gsCode').value='111111'; d.getElementById('gsVerify').click(); await wait(50);
  assert.match(d.getElementById('gsMsg').textContent,/didn't work/);
  assert.ok(d.getElementById('gsGate'),'wrong code keeps the gate');
  d.getElementById('gsCode').value='1234 5678'; d.getElementById('gsVerify').click(); await wait(150);
  assert.deepEqual(calls.at(-1),['verify','natasha@gardenerandson.com','12345678','email']);
  assert.equal(d.getElementById('gsGate'),null,'right code opens the counter');
  assert.equal(dom.window.GS_STEWARD.email,'natasha@gardenerandson.com');
  console.log('signin-code: ok');
})().catch(e=>{console.error(e);process.exitCode=1;});
