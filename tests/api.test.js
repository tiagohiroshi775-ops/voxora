const {test,beforeEach,afterEach}=require('node:test');const assert=require('node:assert/strict');const {spawn}=require('node:child_process');const fs=require('node:fs');const os=require('node:os');const path=require('node:path');let child,dir,base;
beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voxora-test-'));
  child = spawn(process.execPath, ['server.js'], {
    cwd:path.join(__dirname, '..'),
    env:{
      PORT:'0', VOXORA_BIND_HOST:'127.0.0.1', DATA_DIR:dir, VOXORA_TOTP_KEY:'ab'.repeat(32),
      TURN_URL:'turn:relay.example.test:3478?transport=udp, turns:relay.example.test:5349?transport=tcp, turn:relay.example.test:3478?transport=udp, https://ignored.example.test',
      TURN_USERNAME:'test-turn', TURN_CREDENTIAL:'test-only',
    },
    stdio:['ignore','pipe','pipe'],
  });
  base = await new Promise((resolve, reject) => {
    const failure = () => reject(Error('Servidor não iniciou'));
    const timer = setTimeout(failure, 5000);
    child.once('error', error => {clearTimeout(timer); reject(error);});
    child.once('exit', () => {clearTimeout(timer); failure();});
    let startup = '';
    child.stdout.on('data', chunk => {
      startup += chunk;
      const port = /Voxora disponível na porta (\d+)\s/.exec(startup)?.[1];
      if (!port) return;
      clearTimeout(timer);
      resolve('http://127.0.0.1:' + port);
    });
  });
});
afterEach(()=>{child?.kill();if(dir)fs.rmSync(dir,{recursive:true,force:true});});
async function request(route,body,cookie){const r=await fetch(base+'/api/'+route,{method:body===undefined?'GET':'POST',headers:{...(cookie?{Cookie:cookie}:{}),...(body!==undefined?{'Content-Type':'application/json'}:{})},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,body:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};}
async function events(cookie,client){const abort=new AbortController();const r=await fetch(base+'/api/events?client='+client,{headers:{Cookie:cookie},signal:abort.signal});assert.equal(r.status,200);const reader=r.body.getReader(),decoder=new TextDecoder();let buffer='';return {abort,async next(event){const timer=setTimeout(()=>abort.abort(),4000);try{while(true){const idx=buffer.indexOf('\n\n');if(idx>=0){const block=buffer.slice(0,idx);buffer=buffer.slice(idx+2);if(block.startsWith('event: '+event+'\n'))return JSON.parse(block.split('\ndata: ')[1]);continue;}const x=await reader.read();if(x.done)throw Error('SSE closed');buffer+=decoder.decode(x.value,{stream:true});}}finally{clearTimeout(timer);}}};}
test('cadastro, login, persistência, convite, canais privados, chat, voz e sinalização',async()=>{const a=await request('register',{name:'Ana',username:'ana',password:'senha1234'});const b=await request('register',{name:'Beto',username:'beto',password:'senha1234'});assert.equal(a.status,200);assert.equal(b.status,200);assert.equal((await request('login',{username:'ana',password:'senhaerrada'})).status,401);assert.equal((await request('state')).status,401);const g=await request('groups',{name:'Grupo Teste'},a.cookie);assert.equal(g.status,200);const group=g.body.state.groups[0],gid=group.id;const text=group.channels.find(c=>c.type==='text');const vc=group.channels.find(c=>c.type==='voice');assert.equal((await request('message',{group:gid,channel:text.id,text:'invasão'},b.cookie)).status,404);const join=await request('invite',{code:group.code},b.cookie);assert.equal(join.body.state.groups[0].id,gid);const privateRoom=await request('channels',{group:gid,name:'Privada',type:'voice',private:true},a.cookie);const priv=privateRoom.body.state.groups[0].channels.find(c=>c.id===privateRoom.body.channel);assert.ok(priv.code);assert.ok(!(await request('state',undefined,b.cookie)).body.groups[0].channels.some(c=>c.id===priv.id));await request('invite',{code:priv.code},b.cookie);assert.ok((await request('state',undefined,b.cookie)).body.groups[0].channels.some(c=>c.id===priv.id));const msg=await request('message',{group:gid,channel:text.id,text:'Oi!'},b.cookie);assert.equal(msg.status,200);assert.equal((await request('state',undefined,a.cookie)).body.groups[0].channels.find(c=>c.id===text.id).messages[0].text,'Oi!');const ea=await events(a.cookie,'client-aaaaaa'),eb=await events(b.cookie,'client-bbbbbb');try{await ea.next('ready');await eb.next('ready');assert.equal((await request('voice',{client:'client-aaaaaa',call:'fixture-call-client-aaaaaa',group:gid,channel:vc.id},a.cookie)).status,200);const vb=await request('voice',{client:'client-bbbbbb',call:'fixture-call-client-bbbbbb',group:gid,channel:vc.id},b.cookie);assert.equal(vb.body.state.groups[0].channels.find(c=>c.id===vc.id).participants.length,2);assert.equal((await request('status',{client:'client-aaaaaa',call:'fixture-call-client-aaaaaa',screen:true,muted:true},a.cookie)).status,200);assert.equal((await request('signal',{client:'client-aaaaaa',call:'fixture-call-client-aaaaaa',to:'client-bbbbbb',signal:{description:{type:'offer',sdp:'test'}}},a.cookie)).status,200);assert.equal((await eb.next('signal')).from,'client-aaaaaa');assert.equal((await request('voice',{client:'client-bbbbbb',call:'fixture-call-client-bbbbbb'},b.cookie)).status,200);assert.equal((await request('signal',{client:'client-aaaaaa',call:'fixture-call-client-aaaaaa',to:'client-bbbbbb',signal:{}},a.cookie)).status,403);}finally{ea.abort.abort();eb.abort.abort();}const again=await request('login',{username:'ana',password:'senha1234'});assert.equal(again.body.groups[0].id,gid);assert.ok(fs.existsSync(path.join(dir,'db.json')));assert.equal((await fetch(base)).status,200);});

test('link de convite abre a página, associação persiste e logout invalida a sessão',async()=>{
  const owner=await request('register',{name:'Dono',username:'dono',password:'senha1234'});
  const created=await request('groups',{name:'Grupo por link'},owner.cookie);
  const g=created.body.state.groups.find(x=>x.id===created.body.group);
  const url=new URL('/',base);url.searchParams.set('invite',g.code);
  const page=await fetch(url);assert.equal(page.status,200);assert.match(await page.text(),/auth-invite/);
  const guest=await request('register',{name:'Convidado',username:'guest',password:'senha1234'});
  assert.equal((await request('invite',{code:'0000000000'},guest.cookie)).status,404);
  const joined=await request('invite',{code:url.searchParams.get('invite')},guest.cookie);
  assert.equal(joined.status,200);assert.equal(joined.body.group,g.id);
  assert.equal((await request('invite',{code:g.code},guest.cookie)).body.state.groups.length,1);
  assert.equal((await request('logout',{},guest.cookie)).status,200);
  assert.equal((await request('state',undefined,guest.cookie)).status,401);
  const login=await request('login',{username:'guest',password:'senha1234'});
  assert.equal(login.body.groups[0].id,g.id);
});

test('uma conta mantém uma chamada entre dispositivos, corridas e reconexões', async t=>{
  const {randomUUID}=require('node:crypto');
  const credentials={username:'voicehandoff',password:'senha-handoff-qa'};
  const a=await request('register',credentials);
  const b=await request('login',credentials);
  assert.equal(a.status,200);
  assert.equal(b.status,200);
  const groupA=(await request('groups',{name:'Servidor A'},a.cookie)).body.state.groups.at(-1);
  const groupB=(await request('groups',{name:'Servidor B'},a.cookie)).body.state.groups.at(-1);
  const voiceRoom=group=>group.channels.find(channel=>channel.type==='voice').id;
  const pc={client:randomUUID(),group:groupA.id,channel:voiceRoom(groupA),call:randomUUID()};
  const phone={client:randomUUID(),group:groupB.id,channel:voiceRoom(groupB),call:randomUUID()};
  const open=async(cookie,client)=>{
    const stream=await events(cookie,client);
    t.after(()=>stream.abort.abort());
    await stream.next('ready');
    return stream;
  };
  const first=await open(a.cookie,pc.client);
  let second=await open(b.cookie,phone.client);
  const participants=async()=>{
    const current=await request('state',undefined,a.cookie);
    return current.body.groups.flatMap(group=>group.channels.flatMap(channel=>channel.participants))
      .filter(participant=>participant.user===a.body.me.id).map(participant=>participant.id);
  };
  assert.equal((await request('voice',pc,a.cookie)).status,200);
  const collision=await fetch(base+'/api/events?client='+pc.client,{headers:{Cookie:b.cookie}});
  assert.equal(collision.status,409);
  await collision.arrayBuffer();
  assert.equal((await request('voice',{...phone,channel:'inexistente'},b.cookie)).status,403);
  assert.deepEqual(await participants(),[pc.client]);

  assert.equal((await request('voice',phone,b.cookie)).status,200);
  assert.deepEqual(await first.next('call-displaced'),{call:pc.call});
  assert.deepEqual(await participants(),[phone.client]);
  const stale=await request('voice',{...pc,resume:true},a.cookie);
  assert.equal(stale.status,409);
  assert.equal(stale.body.code,'CALL_DISPLACED');
  assert.equal((await request('voice',{...pc,call:undefined},a.cookie)).status,400);

  second.abort.abort();
  const rejoinedPc={...pc,call:randomUUID()};
  assert.equal((await request('voice',rejoinedPc,a.cookie)).status,200);
  second=await open(b.cookie,phone.client);
  assert.equal((await request('voice',{...phone,resume:true},b.cookie)).body.code,'CALL_DISPLACED');
  assert.equal((await request('voice',{...pc,resume:true},a.cookie)).body.code,'CALL_DISPLACED');
  assert.equal((await request('status',{client:pc.client,call:pc.call,camera:true},a.cookie)).status,409);
  assert.equal((await request('voice',{client:pc.client,call:pc.call},a.cookie)).status,200);
  assert.deepEqual(await participants(),[pc.client]);

  const concurrentPc={...rejoinedPc,call:randomUUID()};
  const concurrentPhone={...phone,call:randomUUID()};
  const results=await Promise.all([request('voice',concurrentPc,a.cookie),request('voice',concurrentPhone,b.cookie)]);
  assert.deepEqual(results.map(result=>result.status),[200,200]);
  const remaining=await participants();
  assert.equal(remaining.length,1);
  const pcWins=remaining[0]===pc.client;
  const winner=pcWins?concurrentPc:concurrentPhone;
  const loser=pcWins?concurrentPhone:concurrentPc;
  assert.equal((await request('voice',{...loser,resume:true},pcWins?b.cookie:a.cookie)).body.code,'CALL_DISPLACED');
  assert.equal((await request('voice',{...winner,resume:true},pcWins?a.cookie:b.cookie)).status,200);
  assert.deepEqual(await participants(),[winner.client]);

  assert.equal((await request('logout',{},pcWins?a.cookie:b.cookie)).status,200);
  const remainingCookie=pcWins?b.cookie:a.cookie;
  assert.equal((await request('voice',{...loser,resume:true},remainingCookie)).body.code,'CALL_ENDED');
  assert.equal((await request('voice',{...loser,call:randomUUID()},remainingCookie)).status,200);
});

test('perfil, privacidade, foto, alteração de conta e transmissão simultânea por qualquer membro',async()=>{
 const a=await request('register',{name:'Alice',username:'alice',password:'senha1234'});
 const b=await request('register',{name:'Bruno',username:'bruno',password:'senha1234'});
 const jpg='data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAIAAgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDraKKK+LOc/9k=';
 assert.equal((await request('profile',{name:'Alice nova',bio:'Olá!',avatar:'data:image/svg+xml;base64,AAA='},a.cookie)).status,400);
 const edit=await request('profile',{name:'Alice nova',bio:'Olá!',avatar:jpg},a.cookie);
 assert.equal(edit.status,200);assert.equal(edit.body.state.me.name,'Alice nova');assert.equal(edit.body.state.me.username,'alice');assert.ok(edit.body.state.me.avatar);
 const photo=edit.body.state.me.avatar;
 assert.equal((await fetch(base+photo,{headers:{Cookie:b.cookie}})).status,404);
 const g=(await request('groups',{name:'Grupo Voz'},a.cookie)).body.state.groups[0];
 const joined=await request('invite',{code:g.code},b.cookie);const alice=joined.body.state.groups[0].members.find(m=>m.id===a.body.me.id);assert.equal(alice.bio,'Olá!');assert.equal(alice.username,undefined);assert.equal(alice.avatar,photo);
 assert.equal((await fetch(base+photo,{headers:{Cookie:b.cookie}})).headers.get('content-type'),'image/jpeg');
 const va=await events(a.cookie,'profile-client-a'),vb=await events(b.cookie,'profile-client-b');try{await va.next('ready');await vb.next('ready');const ch=g.channels.find(c=>c.type==='voice');for(const [u,client] of [[a,'profile-client-a'],[b,'profile-client-b']]){const call='fixture-call-'+client;assert.equal((await request('voice',{client,call,group:g.id,channel:ch.id},u.cookie)).status,200);assert.equal((await request('status',{client,call,screen:true},u.cookie)).status,200);}const snap=await request('state',undefined,b.cookie);assert.equal(snap.body.groups[0].channels.find(c=>c.id===ch.id).participants.filter(p=>p.screen).length,2);}finally{va.abort.abort();vb.abort.abort();}
 assert.equal((await request('account',{username:'new',currentPassword:'wrong'},a.cookie)).status,401);
 assert.equal((await request('account',{username:'bruno',currentPassword:'senha1234'},a.cookie)).status,409);
 const updated=await request('account',{username:'new',currentPassword:'senha1234',newPassword:'outrasenha123'},a.cookie);assert.equal(updated.status,200);assert.equal(updated.body.state.me.username,'new');
 assert.equal((await request('login',{username:'alice',password:'senha1234'})).status,401);
 const login=await request('login',{username:'new',password:'outrasenha123'});assert.equal(login.status,200);assert.equal(login.body.me.bio,'Olá!');assert.equal(login.body.me.avatar,photo);
 const removed=await request('profile',{name:'Alice nova',bio:'Olá!',avatar:null},login.cookie);assert.equal(removed.body.state.me.avatar,null);
});

test('usuário único, sessão persistente e exclusão voluntária',async()=>{const a=await request('register',{username:'permanente',password:'senha1234'});assert.equal(a.status,200);assert.equal((await request('register',{username:'PERMANENTE',password:'senha1234'})).status,409);const g=await request('groups',{name:'Permanente'},a.cookie);assert.equal(g.status,200);assert.equal((await request('state',undefined,a.cookie)).body.groups.length,1);assert.equal((await request('delete-account',{currentPassword:'errada'},a.cookie)).status,401);assert.equal((await request('delete-account',{currentPassword:'senha1234'},a.cookie)).status,200);assert.equal((await request('state',undefined,a.cookie)).status,401);assert.equal((await request('login',{username:'permanente',password:'senha1234'})).status,401);const b=await request('register',{username:'novo',password:'senha1234'});assert.equal((await request('invite',{code:g.body.state.groups[0].code},b.cookie)).body.state.groups[0].owner,b.body.me.id);});

test('proteções 1.5: origem, cabeçalhos, cookies e revogação de sessões',async()=>{
 const raw=await fetch(base+'/api/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'securitytest',password:'senha1234'})});
 assert.equal(raw.status,200);
 const set=raw.headers.get('set-cookie');assert.match(set,/HttpOnly/i);assert.match(set,/SameSite=Lax/i);assert.match(set,/Max-Age=2592000/i);
 const first=set.split(';')[0];await raw.json();
 const second=await request('login',{username:'securitytest',password:'senha1234'});
 assert.equal(second.status,200);
 for(const headers of [{Origin:'https://example.invalid'},{'Sec-Fetch-Site':'cross-site'}]){
 const blocked=await fetch(base+'/api/groups',{method:'POST',headers:{...headers,Cookie:first,'Content-Type':'application/json'},body:JSON.stringify({name:'Bloqueado'})});assert.equal(blocked.status,403);
 }
 const page=await fetch(base);assert.equal(page.headers.get('x-frame-options'),'DENY');assert.match(page.headers.get('content-security-policy'),/frame-ancestors 'none'/);assert.equal(page.headers.get('x-content-type-options'),'nosniff');
 assert.equal((await fetch(base+'/pitch-worklet.js')).status,200);
 assert.equal((await request('revoke-other-sessions',{},first)).status,200);
 assert.equal((await request('state',undefined,second.cookie)).status,401);
 assert.equal((await request('state',undefined,first)).status,200);
});

test('2FA activation, login challenge, recovery and disable',async()=>{
 const a=await request('register',{username:'totpuser',password:'senha1234'});
 const old=await request('login',{username:'totpuser',password:'senha1234'});
 const setup=await request('totp-start',{currentPassword:'senha1234'},a.cookie);
 assert.equal(setup.status,200);assert.match(setup.body.secret,/^[A-Z2-7]{32}$/);
 let bits=0,value=0;const bytes=[];for(const c of setup.body.secret){value=(value<<5)|'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c);bits+=5;if(bits>=8){bytes.push((value>>>(bits-8))&255);bits-=8;}}
 const t=require('../security/totp.cjs');const code=t.codeAt(Buffer.from(bytes),Math.floor(Date.now()/30000));
 const confirmed=await request('totp-confirm',{currentPassword:'senha1234',code},a.cookie);
 assert.equal(confirmed.status,200);assert.equal(confirmed.body.recovery.length,10);
 assert.equal((await request('state',undefined,old.cookie)).status,401);
 const challenge=await request('login',{username:'totpuser',password:'senha1234'});assert.equal(challenge.body.twoFactorRequired,true);assert.equal(challenge.cookie,undefined);
 assert.equal((await request('login',{username:'totpuser',password:'senha1234',code})).status,401);
 const recovery=confirmed.body.recovery[0];
 const login=await request('login',{username:'totpuser',password:'senha1234',code:recovery});assert.equal(login.status,200);
 assert.equal((await request('login',{username:'totpuser',password:'senha1234',code:recovery})).status,401);
 assert.equal((await request('totp-disable',{currentPassword:'senha1234',code:confirmed.body.recovery[1]},login.cookie)).status,200);
 assert.equal((await request('login',{username:'totpuser',password:'senha1234'})).body.me.twoFactor,false);
});

test('health check exposes no user or database information',async()=>{
 const r=await fetch(base+'/healthz');assert.equal(r.status,200);assert.deepEqual(await r.json(),{status:'ok'});
});




test('ICE configuration is authenticated and supports multiple TURN transports',async()=>{
 const endpoint=base+'/api/ice';
 assert.equal((await fetch(endpoint)).status,401);
 const account=await request('register',{username:'ice_config_test',password:'senha1234'});
 assert.equal(account.status,200);
 const response=await fetch(endpoint,{headers:{Cookie:account.cookie}});
 assert.equal(response.status,200);
 assert.equal(response.headers.get('cache-control'),'no-store');
 const {iceServers}=await response.json();
 assert.deepEqual(iceServers.at(-1),{
  urls:['turn:relay.example.test:3478?transport=udp','turns:relay.example.test:5349?transport=tcp'],
  username:'test-turn',credential:'test-only',
 });
});
