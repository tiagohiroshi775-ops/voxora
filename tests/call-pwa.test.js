const {test,before,after}=require('node:test');const assert=require('node:assert/strict');const {spawn}=require('node:child_process');const fs=require('node:fs');const os=require('node:os');const path=require('node:path');const net=require('node:net');let child,dir,base;
before(async()=>{dir=fs.mkdtempSync(path.join(os.tmpdir(),'voxora-test-'));const probe=net.createServer();await new Promise(r=>probe.listen(0,'127.0.0.1',r));const port=probe.address().port;await new Promise(r=>probe.close(r));base='http://127.0.0.1:'+port;child=spawn(process.execPath,['server.js'],{cwd:path.join(__dirname,'..'),env:{...process.env,DATABASE_URL:'',RENDER:'',PORT:String(port),DATA_DIR:dir,VOXORA_TOTP_KEY:'ab'.repeat(32)},stdio:['ignore','pipe','pipe']});await new Promise((r,j)=>{const timer=setTimeout(()=>j(Error('Servidor não iniciou')),5000);child.stdout.on('data',()=>{clearTimeout(timer);r();});child.on('error',j);});});
after(()=>{child?.kill();if(dir)fs.rmSync(dir,{recursive:true,force:true});});
async function request(route,body,cookie){const r=await fetch(base+'/api/'+route,{method:body===undefined?'GET':'POST',headers:{...(cookie?{Cookie:cookie}:{}),...(body!==undefined?{'Content-Type':'application/json'}:{})},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,body:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};}
async function events(cookie,client){const abort=new AbortController();const r=await fetch(base+'/api/events?client='+client,{headers:{Cookie:cookie},signal:abort.signal});assert.equal(r.status,200);const reader=r.body.getReader(),decoder=new TextDecoder();let buffer='';return {abort,async next(event){const timer=setTimeout(()=>abort.abort(),4000);try{while(true){const idx=buffer.indexOf('\n\n');if(idx>=0){const block=buffer.slice(0,idx);buffer=buffer.slice(idx+2);if(block.startsWith('event: '+event+'\n'))return JSON.parse(block.split('\ndata: ')[1]);continue;}const x=await reader.read();if(x.done)throw Error('SSE closed');buffer+=decoder.decode(x.value,{stream:true});}}finally{clearTimeout(timer);}}};}

test('call invitation availability follows the active session, private channel access and privacy', async () => {
  const a = await request('register', {username: 'eligibilitycaller', password: 'senha1234'});
  const b = await request('register', {username: 'eligibilitytarget', password: 'senha1234'});
  const {state: {groups: [group]}} = (await request('groups', {name: 'Chamadas privadas'}, a.cookie)).body;
  assert.equal((await request('invite', {code: group.code}, b.cookie)).status, 200);
  const created = await request('channels', {group: group.id, name: 'Voz restrita', type: 'voice', private: true}, a.cookie);
  const channel = created.body.state.groups[0].channels.find(item => item.id === created.body.channel);
  const client = 'eligibility-client-a';
  const call = 'fixture-call-eligibility-client-a';
  const caller = await events(a.cookie, client);
  const target = await events(b.cookie, 'eligibility-client-b');
  try {
    await caller.next('ready');
    await target.next('ready');
    const params = {group: group.id, channel: channel.id, client, target: b.body.me.id};
    const endpoint = 'call-invite?' + new URLSearchParams(params);
    assert.equal((await request(endpoint)).status, 401);
    assert.deepEqual((await request(endpoint, undefined, a.cookie)).body, {available: false});
    assert.equal((await request('voice', {...params, call}, a.cookie)).status, 200);
    assert.deepEqual((await request(endpoint, undefined, a.cookie)).body, {available: false});
    assert.equal((await request('invite', {code: channel.code}, b.cookie)).status, 200);
    assert.deepEqual((await request(endpoint, undefined, a.cookie)).body, {available: true});
    assert.deepEqual((await request(endpoint, undefined, b.cookie)).body, {available: false});
    assert.equal((await request('call-invite', params, a.cookie)).status, 200);
    assert.equal((await target.next('call-invite')).channel, channel.id);
    assert.equal((await request('social/relationships', {user: a.body.me.id, action: 'block'}, b.cookie)).status, 200);
    assert.deepEqual((await request(endpoint, undefined, a.cookie)).body, {available: false});
    assert.equal((await request('call-invite', params, a.cookie)).status, 409);
  } finally {
    caller.abort.abort();
    target.abort.abort();
  }
});
test('PWA public assets, opt-in camera state and authorized call invitations',async()=>{const manifest=await fetch(base+'/manifest.webmanifest');assert.equal(manifest.status,200);assert.equal((await manifest.json()).display,'standalone');for(const route of ['/sw.js','/icon-192.png','/icon-512.png'])assert.equal((await fetch(base+route)).status,200);const a=await request('register',{username:'invitecaller',password:'senha1234'}),b=await request('register',{username:'invitetarget',password:'senha1234'}),outsider=await request('register',{username:'inviteoutsider',password:'senha1234'});assert.equal(a.status,200);assert.equal(b.status,200);assert.equal(outsider.status,200);const g=(await request('groups',{name:'Convites de chamada'},a.cookie)).body.state.groups[0],ch=g.channels.find(c=>c.type==='voice');await request('invite',{code:g.code},b.cookie);const ea=await events(a.cookie,'call-invite-a'),eb=await events(b.cookie,'call-invite-b');try{await ea.next('ready');await eb.next('ready');const payload={client:'call-invite-a',group:g.id,channel:ch.id,target:b.body.me.id};assert.equal((await request('call-invite',payload,a.cookie)).status,403);assert.equal((await request('voice',{client:'call-invite-a',call:'fixture-call-invite-a',group:g.id,channel:ch.id},a.cookie)).status,200);assert.equal((await request('call-invite',{...payload,target:outsider.body.me.id},a.cookie)).status,403);assert.equal((await request('call-invite',payload,b.cookie)).status,403);assert.equal((await request('call-invite',payload,a.cookie)).status,200);const invite=await eb.next('call-invite');assert.equal(invite.channel,ch.id);assert.equal(invite.caller,'call-invite-a');assert.ok(invite.expires>Date.now());const s=await request('status',{client:'call-invite-a',call:'fixture-call-invite-a',camera:true},a.cookie);assert.equal(s.body.state.groups[0].channels.find(c=>c.id===ch.id).participants[0].camera,true);const text=g.channels.find(c=>c.type==='text');assert.equal((await request('message',{group:g.id,channel:text.id,text:'Nova mensagem'},a.cookie)).status,200);assert.equal((await eb.next('message-notice')).channel,text.id);}finally{ea.abort.abort();eb.abort.abort();}});
