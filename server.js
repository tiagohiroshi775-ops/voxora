'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const socialState = require('./social/state');
const createSocialApi = require('./social/api');
const {sanitizeAvatar} = require('./social/images');
const totp=require('./security/totp.cjs');
const postgres = require('./infrastructure/postgres');
const snapshots = require('./infrastructure/snapshot');
const createRealtime = require('./infrastructure/realtime');
const traffic = require('./infrastructure/traffic')(fail);
const quotas = require('./infrastructure/quotas')(fail);
const metrics = require('./infrastructure/metrics')();
const createAdmin = require('./admin/routes');
const iceServers = require('./infrastructure/ice');
const {limit, body} = traffic;
const scryptPassword = (...args) => traffic.hash(scrypt, ...args);

const twoFactorKey=()=>{const value=process.env.VOXORA_TOTP_KEY||'';if(!/^[a-f0-9]{64}$/i.test(value))fail(503,'Autenticação em dois fatores indisponível.');return Buffer.from(value,'hex');};
const pendingTotp=new Map();setInterval(()=>{for(const [uid,p] of pendingTotp)if(p.exp<Date.now())pendingTotp.delete(uid);},60000).unref();
function requireSecond(u,code){if(!u.totp)return;const value=typeof code==='string'?code.trim():'';const recovery=crypto.createHash('sha256').update(value.toUpperCase()).digest('hex');const idx=(u.totp.recovery||[]).indexOf(recovery);if(idx>=0){u.totp.recovery.splice(idx,1);return;}const step=totp.verify(totp.unseal(u.totp.secret,twoFactorKey()),value,{lastStep:u.totp.lastStep});if(step===null)fail(401,'Código de autenticação inválido ou já utilizado.');u.totp.lastStep=step;}
async function requirePassword(u,pass){if(typeof pass!=='string'||!pass||pass.length>128||!crypto.timingSafeEqual(await scryptPassword(pass,u.salt,64),Buffer.from(u.digest,'hex')))fail(401,'Senha atual incorreta.');}
function revokeOthers(uid,key){for(const k of Object.keys(db.sessions))if(k!==key&&db.sessions[k].user===uid)delete db.sessions[k];activeCallOwner(uid);for(const c of [...online.values()])if(c.uid===uid&&c.session!==key){remove(c);c.res.end();}}
const { promisify } = require('node:util');
const scrypt = promisify(crypto.scrypt);
const ROOT = path.join(__dirname,'public');
const DATA = process.env.DATA_DIR || path.join(__dirname,'data');
fs.mkdirSync(DATA,{recursive:true});
const FILE = path.join(DATA,'db.json');
const SESSION_TTL=30*24*60*60*1000;
const usersById = new Map();
let db={users:[],groups:[],sessions:{}},pool=null,revision=0,pruneSessionsAt=0,writeQueue=Promise.resolve(),storageBroken=false;
const usernameOf=v=>typeof v==='string'?v.trim().toLowerCase():'';
const validUsername=v=>/^[a-z0-9][a-z0-9_.-]{2,23}$/.test(v);
function migrate(){
  socialState.migrate(db);
  const used=new Set(db.users.filter(u=>u.username).map(u=>u.username));
  for(const u of db.users){
    if(!u.username){let base=(u.email?.split('@')[0]||u.name||'usuario').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9_.-]/g,'').replace(/^[^a-z0-9]+/,'').slice(0,18);if(base.length<3)base='usuario';let name=base,n=1;while(used.has(name))name=base+'-'+n++;u.username=name;used.add(name);}
    if(u.avatar&&!u.avatarData){const f=path.join(DATA,u.id+'.jpg');if(fs.existsSync(f))u.avatarData=fs.readFileSync(f).toString('base64');else u.avatar=null;}
  }
  for(const [k,v] of Object.entries(db.sessions)){if(v.exp&&v.exp<=Date.now())delete db.sessions[k];else if(!v.exp)v.exp=Date.now()+SESSION_TTL;}
}
async function initStorage(){
  if(process.env.RENDER==='true'&&!process.env.DATABASE_URL)throw Error('Configure DATABASE_URL antes de publicar.');
  if(fs.existsSync(FILE))db=JSON.parse(fs.readFileSync(FILE,'utf8'));
  if(process.env.DATABASE_URL){
    pool = await postgres.connect(process.env.DATABASE_URL, markStorageBroken);
    await pool.query(fs.readFileSync(path.join(__dirname, 'migrations/001-social-images.sql'), 'utf8'));
    await pool.query('CREATE TABLE IF NOT EXISTS voxora_state (id integer PRIMARY KEY CHECK (id=1), payload jsonb NOT NULL, revision bigint NOT NULL DEFAULT 0)');
    const seed = await pool.connect();
    try {
      const {localImages, ...payload} = db;
      await seed.query('BEGIN');
      const inserted = await seed.query(
        'INSERT INTO voxora_state (id,payload) VALUES (1,$1::jsonb) ON CONFLICT (id) DO NOTHING',
        [JSON.stringify(payload)]);
      if (inserted.rowCount && localImages) {
        for (const image of Object.values(localImages)) {
          await seed.query('INSERT INTO voxora_images (id,scope,mime,bytes) VALUES ($1,$2,$3,$4)',
            [image.id,image.scope,image.mime,Buffer.from(image.bytes,'base64')]);
        }
      }
      await seed.query('COMMIT');
    } catch (error) {
      await seed.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      seed.release();
    }
    const r=await pool.query('SELECT payload,revision FROM voxora_state WHERE id=1');db=r.rows[0].payload;revision=r.rows[0].revision;
  }
  if (pool) await postgres.migrate(pool);
  migrate();
  for (const user of db.users) usersById.set(user.id, user);
  quotas.rebuild(db);
  await save();
}
const online = new Map();
// Keep the current call owner when its event stream reconnects.
const callOwners = new Map();
const displacedCallMessage = 'A chamada foi transferida para outro dispositivo.';
function activeCallOwner(uid) {
  const owner = callOwners.get(uid);
  if (!owner || db.sessions[owner.session]?.exp > Date.now()) return owner;
  callOwners.delete(uid);
}
function ownsCall(owner, client, call) {
  return owner?.id===client.id && owner.session===client.session && owner.call===call;
}
function resetCall(client) {
  client.room=null;
  client.muted=false;
  client.screen=false;
  client.camera=false;
}
function rejectStaleCall(owner) {
  if (owner) fail(409,displacedCallMessage,'CALL_DISPLACED');
  fail(409,'A chamada não está mais ativa. Entre novamente.','CALL_ENDED');
}
const id = () => crypto.randomUUID();
const code = () => { let c; do {c=crypto.randomBytes(5).toString('hex').toUpperCase()} while(db.groups.some(g=>g.code===c||g.channels.some(r=>r.code===c))); return c; };
const hash = t => crypto.createHash('sha256').update(t).digest('hex');
const clean = (v,n=60) => typeof v==='string'?v.trim().slice(0,n):'';
function markStorageBroken() {
  if (storageBroken) return;
  storageBroken = true;
  for (const client of online.values()) client.res.destroy();
  console.error('Armazenamento indisponível.');
}

async function save(changes = {}) {
  if (storageBroken) fail(503, 'Banco indisponível. Tente novamente mais tarde.');
  const {image, deleteImages} = changes;
  const now = Date.now();
  if (now >= pruneSessionsAt) {
    pruneSessionsAt = now + 60_000;
    for (const [key, session] of Object.entries(db.sessions)) {
      if (session.exp <= now) delete db.sessions[key];
    }
    for (const [uid, owner] of callOwners) {
      if (!db.sessions[owner.session]) callOwners.delete(uid);
    }
  }
  if (!pool) {
    if (image) {
      db.localImages ??= {};
      db.localImages[image.id] = {...image, bytes:image.bytes.toString('base64')};
    }
    for (const id of deleteImages || []) delete db.localImages?.[id];
  }
  const payload = JSON.stringify(db);
  async function update(client) {
    const result = await client.query(
      'UPDATE voxora_state SET payload=$1::jsonb,revision=revision+1 WHERE id=1 AND revision=$2 RETURNING revision',
      [payload, revision]);
    if (result.rowCount !== 1) throw new Error('Conflito de persistência');
    return result.rows[0].revision;
  }
  const work = writeQueue.then(async () => {
    if (storageBroken) throw new Error('Armazenamento indisponível.');
    if (pool) revision = await postgres.persist(pool, update, changes);
    else {
      await fs.promises.writeFile(FILE + '.tmp', payload, {mode:0o600});
      await fs.promises.rename(FILE + '.tmp', FILE);
    }
  });
  writeQueue = work.catch(markStorageBroken);
  try { await work; }
  catch { fail(503, 'Não foi possível salvar. Tente novamente mais tarde.'); }
}
async function getSocialImage(id, scope) {
  if (pool) {
    if (!scope) return (await pool.query('SELECT scope FROM voxora_images WHERE id=$1',[id])).rows[0]?.scope;
    return (await pool.query('SELECT mime,bytes FROM voxora_images WHERE id=$1 AND scope=$2',[id,scope])).rows[0];
  }
  const image = db.localImages?.[id];
  if (!scope) return image?.scope;
  if (image?.scope === scope) return {mime:image.mime, bytes:Buffer.from(image.bytes,'base64')};
}
function fail(status,msg,reason){throw Object.assign(new Error(msg),{status,reason});}
function json(res,status,obj){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(obj));}
function session(req){const token=(req.headers.cookie||'').match(/(?:^|;\s*)voxora=([a-f0-9]{64})(?=;|$)/)?.[1]; const key=token&&hash(token);const s=key&&db.sessions[key];return s&&s.exp>Date.now()?{user:usersById.get(s.user),key,token,secondFactor:s.secondFactor===true}:null;}
function cookie(req,res,token){res.setHeader('Set-Cookie',`voxora=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000${process.env.RENDER==='true'||req.socket.encrypted||req.headers['x-forwarded-proto']==='https'?'; Secure':''}`);}
async function setSession(req,res,u){const token=crypto.randomBytes(32).toString('hex');db.sessions[hash(token)]={user:u.id,exp:Date.now()+SESSION_TTL,secondFactor:!!u.totp};await save();cookie(req,res,token);}
function userView(u){if(!u)return {id:null,name:'Conta excluída',bio:'',avatar:null};return {id:u.id,name:u.name,bio:u.bio||'',avatar:u.avatar?`/api/avatar/${u.id}?v=${u.avatar}`:null};}
function ownView(u){return {...userView(u),username:u.username,twoFactor:!!u.totp};}
function member(g,u){return g.members.includes(u);}
function accessible(c,u,g){return member(g,u)&&(!c.private||c.allowed.includes(u)||g.owner===u);}
function findGroup(gid,u){const g=db.groups.find(x=>x.id===gid);if(!g||!member(g,u))fail(404,'Grupo não encontrado.');return g;}
function findRoom(gid,cid,u){const g=findGroup(gid,u);const c=g.channels.find(x=>x.id===cid);if(!c||!accessible(c,u,g))fail(403,'Você não tem acesso a este canal.');return {g,c};}
function callInviteRecipients(s, {group, channel, client, target}) {
  const uid = s.user.id;
  const {g,c} = findRoom(group, channel, uid);
  const caller = online.get(client);
  if (c.type !== 'voice' || !caller || !live(caller) || caller.uid !== uid ||
      caller.session !== s.key || caller.room !== c.id || typeof target !== 'string' ||
      target === uid || !accessible(c, target, g)) fail(403, 'Convite indisponível.');
  const targets = canSeePresence(uid, target, db.social, true)
    ? [...online.values()].filter(entry => entry.uid === target && entry.room !== c.id && live(entry))
    : [];
  if (!targets.length) fail(409, 'Participante offline ou já na chamada.');
  return {g,c,caller,targets};
}
const snapshotViews = {ownView, userView, accessible, canSeePresence};
const snapshotContext = () => snapshots.prepare(usersById, online, live, userView);
function snapshot(uid, context = snapshotContext()) {
  return snapshots.render(db, uid, context, snapshotViews);
}
const {emit, broadcast, remove, detach} = createRealtime({
  online, live, context:snapshotContext, render:snapshot,
  onLeave(client) {
    if (!isOnline(client.uid)) presenceChanged(client.uid);
  },
});
const admin = createAdmin({fail, json, db:() => db, pool:() => pool, online, live, metrics});
function live(client) {
  return !storageBroken && db.sessions[client.session]?.exp > Date.now();
}
function isOnline(uid) {
  for (const client of online.values()) if (client.uid === uid && live(client)) return true;
  return false;
}
function notifySocial(users, event, data) {
  const recipients = new Set(users);
  for (const client of online.values()) {
    if (recipients.has(client.uid) && live(client)) emit(client,event,data);
  }
}
function canSeePresence(viewer, subject, state = db.social, sharedServer) {
  const shared = sharedServer ?? ((state.privacy[subject] || 'servers') === 'servers' &&
    db.groups.some(group => member(group,viewer) && member(group,subject)));
  return socialState.canSeePresence(state,viewer,subject,shared);
}
function presenceChanged(subject, previous) {
  const viewers = new Set();
  for (const client of online.values()) {
    if (canSeePresence(client.uid,subject) ||
        (previous && canSeePresence(client.uid,subject,previous))) viewers.add(client.uid);
  }
  notifySocial(viewers,'social-refresh',{});
  if (previous) broadcast();
}
function authorize(req) {
  if (storageBroken) fail(503, 'Banco indisponível.');
  if (!session(req)?.user) fail(401, 'Faça login para continuar.');
}
const channel=(name,type,owner,priv=false)=>({id:id(),name,type,owner,private:priv,code:priv?code():null,allowed:[owner],messages:[]});
const socialApi = createSocialApi({
  db: () => db, user: uid => usersById.get(uid), fail, json, body, limit, save, quotas,
  page: (conversation, before, size) => pool && postgres.page(pool, conversation, before, size),
  notify: notifySocial, isOnline,
  presenceChanged, canSeePresence, refreshLegacy: broadcast, findRoom, getImage: getSocialImage, authorize, committed: () => writeQueue,
  channelNotice(g, c, message) {
    notifySocial(g.members.filter(uid => uid !== message.user && accessible(c,uid,g)),
      'message-notice',{group:g.id,channel:c.id,id:message.id});
    broadcast();
  },
});
const server=http.createServer({headersTimeout:10_000, requestTimeout:20_000,
  keepAliveTimeout:5000, connectionsCheckingInterval:1000}, async(req,res)=>{
  try{
  const url=new URL(req.url,'http://localhost');const p=url.pathname;const method=req.method;
  res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','same-origin');res.setHeader('X-Frame-Options','DENY');res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'");if(process.env.RENDER==='true')res.setHeader('Strict-Transport-Security','max-age=31536000');res.setHeader('Permissions-Policy','microphone=(self), camera=(self), display-capture=(self)');
  if(p==='/healthz'&&method==='GET'){
    if(storageBroken)return json(res,503,{status:'unavailable'});
    return json(res,200,{status:'ok'});
  }
  if (p.startsWith('/api/') || p === '/admin' || p.startsWith('/admin/')) {
    metrics.observe(res, p === '/api/events');
    if(storageBroken)fail(503,'Banco indisponível.');
    if (p !== '/api/events' || method !== 'GET') traffic.admit(res);
    if (p === '/admin' || p.startsWith('/admin/') || p === '/api/admin' || p.startsWith('/api/admin/')) {
      await writeQueue;
      return await admin(req, res, p, () => {
        if (storageBroken) fail(503, 'Banco indisponível.');
        return session(req);
      });
    }
  }
  if(method==='POST'){if(req.headers['sec-fetch-site']==='cross-site')fail(403,'Origem não permitida.');if(req.headers.origin){const host=req.headers.host;let origin;try{origin=new URL(req.headers.origin);}catch{fail(403,'Origem não permitida.');}if(origin.host!==host||!['https:','http:'].includes(origin.protocol))fail(403,'Origem não permitida.');}}
  if(p==='/api/register'||p==='/api/login'){
    if(method!=='POST')fail(405,'Método inválido.');limit('auth:'+req.socket.remoteAddress,25,60000);const b=await body(req);const username=usernameOf(b.username);const pass=typeof b.password==='string'?b.password:'';
    if(!validUsername(username)||pass.length<8||pass.length>128)fail(400,'Use um usuário de 3 a 24 caracteres (letras, números, ponto, hífen ou _) e uma senha de 8 a 128 caracteres.');
    limit('auth-user:'+username,15,60000);
    let u=db.users.find(x=>x.username===username);
    if(p.endsWith('register')){const name=username;if(u)fail(409,'Este usuário já existe.');const salt=crypto.randomBytes(16).toString('hex');const digest=(await scryptPassword(pass,salt,64)).toString('hex');if(db.users.some(x=>x.username===username))fail(409,'Este usuário já existe.');u={id:id(),name,username,salt,digest};db.users.push(u);usersById.set(u.id,u);}
    else {const salt=u?.salt;const digest=await scryptPassword(pass,salt||'invalid-salt',64);if(!u||u.salt!==salt||!db.users.includes(u)||!crypto.timingSafeEqual(digest,Buffer.from(u.digest,'hex')))fail(401,'Usuário ou senha incorretos.');if(u.totp&&!b.code)return json(res,200,{twoFactorRequired:true});requireSecond(u,b.code);}
    await setSession(req,res,u);return json(res,200,snapshot(u.id));
  }
  if(p.startsWith('/api/')){
    const s=session(req);if(!s?.user)fail(401,'Faça login para continuar.');const uid=s.user.id;
    limit('api:'+uid,2400,60_000);
    if(p.startsWith('/api/social/')){
      await writeQueue;
      authorize(req);
      return await socialApi(req,res,url,s);
    }
    if(p.startsWith('/api/avatar/')&&method==='GET'){
      const target = usersById.get(p.slice('/api/avatar/'.length));
      const visible = target && (target.id === uid || socialState.friends(db.social, uid, target.id) ||
        db.groups.some(group => member(group, uid) && member(group, target.id)));
      if (!visible || !target.avatar || !target.avatarData) fail(404, 'Foto não encontrada.');
      res.writeHead(200, {'Content-Type':'image/jpeg', 'Cache-Control':'private, no-cache'});
      return res.end(Buffer.from(target.avatarData, 'base64'));
    }
    if(p==='/api/state'&&method==='GET'){cookie(req,res,s.token);return json(res,200,snapshot(uid));}
    if (p === '/api/call-invite' && method === 'GET') {
      limit('call-invite-check:' + uid, 60, 60_000);
      try {
        callInviteRecipients(s, Object.fromEntries(url.searchParams));
        return json(res, 200, {available: true});
      } catch (error) {
        if (![403, 404, 409].includes(error.status)) throw error;
        return json(res, 200, {available: false});
      }
    }
    if(p==='/api/ice'&&method==='GET'){
      limit('ice:'+uid, 30, 60_000);
      return json(res,200,{iceServers:iceServers()});
    }
    if(p==='/api/events'&&method==='GET'){
      const cid=clean(url.searchParams.get('client'),80);if(!/^[a-zA-Z0-9-]{10,80}$/.test(cid))fail(400,'Cliente inválido.');const old=online.get(cid);if(old&&(old.uid!==uid||(old.session!==s.key&&live(old))))fail(409,'Cliente já conectado.');
      limit('events:'+uid,30,60000);
      if(!old&&[...online.values()].filter(client=>client.uid===uid).length>=12)fail(429,'Muitas conexões abertas.');
      if(!old && online.size >= 512) fail(503,'Capacidade de conexões SSE atingida.');
      const wasOnline=isOnline(uid);
      if(old){detach(old);old.res.destroy();}
      res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache, no-transform','Connection':'keep-alive','X-Accel-Buffering':'no'});res.write(': connected\n\n');const client={id:cid,uid,session:s.key,res,room:null,muted:false,screen:false};online.set(cid,client);res.once('close',()=>remove(client));res.once('error',()=>remove(client));emit(client,'ready',{id:cid});if(!wasOnline)presenceChanged(uid);broadcast();return;
    }
    if(method!=='POST')fail(405,'Método inválido.');if(p!=='/api/signal')limit('write:'+uid,180,60000);const b=await body(req);authorize(req);let result={};
    switch(p){
      case '/api/profile': {const name=clean(b.name,32);if(name.length<2)fail(400,'Nome precisa ter pelo menos 2 caracteres.');let photo;if(typeof b.avatar==='string'){if(!/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(b.avatar))fail(400,'Foto inválida.');photo=Buffer.from(b.avatar.split(',')[1],'base64');if(photo.length>120000||photo.length<4||photo[0]!==255||photo[1]!==216||photo.at(-2)!==255||photo.at(-1)!==217)fail(400,'Foto inválida ou muito grande.');photo=await sanitizeAvatar(photo,fail);authorize(req);}if(photo||b.avatar===null)quotas.avatarChange(s.user,photo?.length||0);if(photo){s.user.avatarData=photo.toString('base64');s.user.avatar=id();}else if(b.avatar===null){s.user.avatar=null;delete s.user.avatarData;fs.rmSync(path.join(DATA,uid+'.jpg'),{force:true});}s.user.name=name;s.user.bio=clean(b.bio,160);await save();break;}
      case '/api/totp-start': {limit('account:'+uid,8,60000);await requirePassword(s.user,b.currentPassword);authorize(req);if(s.user.totp)fail(409,'Autenticação já ativa.');const key=twoFactorKey();const secret=totp.newSecret();pendingTotp.set(uid,{secret:totp.seal(secret,key),exp:Date.now()+300000,session:s.key});return json(res,200,{secret:totp.encodeBase32(secret)});}
      case '/api/totp-confirm': {limit('account:'+uid,8,60000);await requirePassword(s.user,b.currentPassword);authorize(req);const pending=pendingTotp.get(uid);if(s.user.totp||!pending||pending.exp<Date.now()||pending.session!==s.key)fail(400,'Inicie a configuração novamente.');const step=totp.verify(totp.unseal(pending.secret,twoFactorKey()),b.code);if(step===null)fail(401,'Código inválido.');const recovery=Array.from({length:10},()=>crypto.randomBytes(12).toString('hex').toUpperCase());s.user.totp={secret:pending.secret,lastStep:step,recovery:recovery.map(x=>crypto.createHash('sha256').update(x).digest('hex'))};pendingTotp.delete(uid);revokeOthers(uid,s.key);await save();return json(res,200,{recovery,state:snapshot(uid)});}
      case '/api/totp-disable': {limit('account:'+uid,8,60000);await requirePassword(s.user,b.currentPassword);authorize(req);if(!s.user.totp)fail(400,'Autenticação não está ativa.');requireSecond(s.user,b.code);delete s.user.totp;db.sessions[s.key].secondFactor=false;revokeOthers(uid,s.key);await save();break;}
      case '/api/account': {limit('account:'+uid,8,60000);const username=usernameOf(b.username);const current=typeof b.currentPassword==='string'?b.currentPassword:'';const next=typeof b.newPassword==='string'?b.newPassword:'';if(!validUsername(username))fail(400,'Usuário inválido.');if(current.length>128||!current||!crypto.timingSafeEqual(await scryptPassword(current,s.user.salt,64),Buffer.from(s.user.digest,'hex')))fail(401,'Senha atual incorreta.');authorize(req);requireSecond(s.user,b.code);if(next&&(next.length<8||next.length>128))fail(400,'A nova senha deve ter de 8 a 128 caracteres.');const salt=next?crypto.randomBytes(16).toString('hex'):null;const digest=next?(await scryptPassword(next,salt,64)).toString('hex'):null;authorize(req);if(db.users.some(u=>u.id!==uid&&u.username===username))fail(409,'Este usuário já existe.');s.user.username=username;delete s.user.email;if(next){s.user.salt=salt;s.user.digest=digest;for(const k of Object.keys(db.sessions))if(k!==s.key&&db.sessions[k].user===uid)delete db.sessions[k];for(const c of [...online.values()])if(c.uid===uid&&c.session!==s.key){remove(c);c.res.end();}}await save();break;}
      case '/api/delete-account':{
        limit('account:'+uid,8,60000);const current=typeof b.currentPassword==='string'?b.currentPassword:'';
        if(!current||current.length>128||!crypto.timingSafeEqual(await scryptPassword(current,s.user.salt,64),Buffer.from(s.user.digest,'hex')))fail(401,'Senha atual incorreta.');authorize(req);requireSecond(s.user,b.code);
        callOwners.delete(uid);
        for(const c of [...online.values()])if(c.uid===uid){detach(c);c.res.end();}
        for(const g of db.groups){g.members=g.members.filter(m=>m!==uid);if(g.owner===uid)g.owner=g.members[0]||null;for(const c of g.channels){c.allowed=c.allowed.filter(m=>m!==uid);if(c.owner===uid)c.owner=g.owner;if(c.type==='text')for(const m of c.messages)if(m.user===uid){m.user=null;m.name='Conta excluída';}}}
        for(const k of Object.keys(db.sessions))if(db.sessions[k].user===uid)delete db.sessions[k];
        socialState.removeUser(db.social,uid);
        for (const target of [...db.groups, ...Object.values(db.social.conversations)]) {
          for (const image of Object.values(target.artwork || {})) {
            if (image.uploader === uid) delete image.uploader;
          }
        }
        quotas.forgetUser(uid);db.users=db.users.filter(u=>u.id!==uid);usersById.delete(uid);fs.rmSync(path.join(DATA,uid+'.jpg'),{force:true});await save({anonymize:uid});broadcast();
        notifySocial(db.users.map(user=>user.id),'social-refresh',{});
        res.setHeader('Set-Cookie','voxora=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');return json(res,200,{ok:true});
      }
      case '/api/revoke-other-sessions': {limit('account:'+uid,8,60000);revokeOthers(uid,s.key);await save();break;}
      case '/api/logout':delete db.sessions[s.key];activeCallOwner(uid);await save();for(const c of [...online.values()])if(c.session===s.key){remove(c);c.res.end();}res.setHeader('Set-Cookie','voxora=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');return json(res,200,{ok:true});
      case '/api/groups': {const name=clean(b.name,40);if(name.length<2)fail(400,'Nome do grupo muito curto.');if(db.groups.filter(g=>g.owner===uid).length>=30)fail(400,'Limite de grupos atingido.');const g={id:id(),name,owner:uid,code:code(),members:[uid],channels:[channel('geral','text',uid),channel('Cinema','voice',uid),channel('Resenha','voice',uid)]};db.groups.push(g);await save();result={group:g.id};break;}
      case '/api/invite': {limit('invite:'+uid,12,60000);const val=clean(b.code,32).toUpperCase();const g=db.groups.find(x=>x.code===val||x.channels.some(c=>c.code===val));if(!g)fail(404,'Código de convite inválido.');const c=g.channels.find(x=>x.code===val);if(!member(g,uid))g.members.push(uid);if(!g.owner){g.owner=uid;for(const ch of g.channels)if(!ch.owner)ch.owner=uid;}if(c&&!c.allowed.includes(uid))c.allowed.push(uid);await save();result={group:g.id,channel:c?.id};break;}
      case '/api/channels': {const g=findGroup(b.group,uid);const name=clean(b.name,40);if(name.length<2)fail(400,'Nome do canal muito curto.');if(g.channels.length>=50)fail(400,'Limite de canais atingido.');const c=channel(name,b.type==='text'?'text':'voice',uid,!!b.private);g.channels.push(c);await save();result={channel:c.id};break;}
      case '/api/message': {limit('msg:'+uid,30,10000);const {g,c}=findRoom(b.group,b.channel,uid);const msg=clean(b.text,2000);if(c.type!=='text'||!msg)fail(400,'Mensagem inválida.');const message={id:id(),user:uid,name:s.user.name,text:msg,time:Date.now()};c.messages.push(message);const evicted=c.messages.length>500?c.messages.shift():null;const image=evicted?.attachment;if(image)quotas.change(evicted.user,g.id,-image.size);await save({deleteImages:image?[image.id]:[]});for(const target of online.values())if(target.uid!==uid&&accessible(c,target.uid,g))emit(target,'message-notice',{group:g.id,channel:c.id,id:message.id});break;}
      case '/api/voice': {
        const client=online.get(b.client);
        if(!client||client.uid!==uid||client.session!==s.key)fail(409,'Conexão em tempo real indisponível.');
        const owner=activeCallOwner(uid);
        if(!b.channel){
          if(ownsCall(owner,client,b.call)){callOwners.delete(uid);resetCall(client);}
          break;
        }
        if(typeof b.call!=='string'||!/^[a-zA-Z0-9-]{20,80}$/.test(b.call)){
          fail(400,'Atualize o Voxora antes de entrar na chamada.');
        }
        if(b.resume===true&&(!ownsCall(owner,client,b.call)||owner.group!==b.group||owner.room!==b.channel)){
          rejectStaleCall(owner);
        }
        const {g,c}=findRoom(b.group,b.channel,uid);
        if(c.type!=='voice')fail(400,'Canal inválido.');
        if([...online.values()].filter(x=>x.room===c.id&&x.uid!==uid&&live(x)).length>=6){
          fail(409,'Canal cheio (6 participantes no protótipo).');
        }
        // Validate the destination before moving the account. No await in this transition.
        if(owner && !ownsCall(owner,client,b.call)){
          const displaced=online.get(owner.id);
          if(displaced&&displaced!==client&&displaced.session===owner.session){
            resetCall(displaced);
            emit(displaced,'call-displaced',{call:owner.call});
          }
        }
        callOwners.set(uid,{id:client.id,session:s.key,group:g.id,room:c.id,call:b.call});
        client.room=c.id;client.muted=!!b.muted;client.screen=false;client.camera=false;
        break;
      }
      case '/api/status': {
        const client=online.get(b.client);
        if(!client||client.uid!==uid||client.session!==s.key)fail(409,'Você não está em uma chamada.');
        const owner=callOwners.get(uid);
        if(!ownsCall(owner,client,b.call)||!client.room)rejectStaleCall(owner);
        if(typeof b.muted==='boolean')client.muted=b.muted;
        if(typeof b.screen==='boolean')client.screen=b.screen;
        if(typeof b.camera==='boolean')client.camera=b.camera;
        break;
      }
      case '/api/call-invite': {
        limit('call-invite:' + uid, 5, 60_000);
        const {g,c,caller,targets} = callInviteRecipients(s, b);
        const invite = {group:g.id,channel:c.id,room:c.name,name:s.user.name,caller:caller.id,expires:Date.now()+30_000};
        for (const target of targets) emit(target, 'call-invite', invite);
        return json(res, 200, {ok: true});
      }
      case '/api/signal': {limit('signal:'+uid,600,60000);const a=online.get(b.client),z=online.get(b.to);if(!a||a.uid!==uid||a.session!==s.key||!a.room||!ownsCall(callOwners.get(uid),a,b.call)||!z||!live(z)||z.room!==a.room)fail(403,'Participante indisponível.');if(!b.signal||typeof b.signal!=='object')fail(400,'Sinal inválido.');emit(z,'signal',{from:a.id,signal:b.signal});return json(res,200,{ok:true});}
      case '/api/delete-channel': {const {g,c}=findRoom(b.group,b.channel,uid);if(c.owner!==uid&&g.owner!==uid)fail(403,'Sem permissão.');if(g.channels.length===1)fail(400,'Mantenha pelo menos um canal.');for(const x of online.values())if(x.room===c.id)resetCall(x);for(const [account,owner] of callOwners)if(owner.room===c.id)callOwners.delete(account);const deleteImages=[];for(const m of c.messages)if(m.attachment){deleteImages.push(m.attachment.id);quotas.change(m.user,g.id,-m.attachment.size);}g.channels=g.channels.filter(x=>x.id!==c.id);await save({deleteImages});break;}
      default:fail(404,'Rota não encontrada.');
    }
    broadcast();return json(res,200,{ok:true,...result,state:snapshot(uid)});
  }
  if(method!=='GET'&&method!=='HEAD')fail(405,'Método inválido.');const files={'/':'index.html','/index.html':'index.html','/style.css':'style.css','/share-source.js':'share-source.js','/app.js':'app.js','/stream-performance.js':'stream-performance.js','/social-interface.js':'social-interface.js','/social-interface.css':'social-interface.css','/logo.svg':'logo.svg','/pitch-worklet.js':'pitch-worklet.js','/manifest.webmanifest':'manifest.webmanifest','/sw.js':'sw.js','/icon-192.png':'icon-192.png','/icon-512.png':'icon-512.png'};const name=files[p];if(!name)fail(404,'Página não encontrada.');const mime={html:'text/html; charset=utf-8',css:'text/css; charset=utf-8',js:'application/javascript; charset=utf-8',svg:'image/svg+xml',png:'image/png',webmanifest:'application/manifest+json'};res.writeHead(200,{'Content-Type':mime[name.split('.').pop()],'Cache-Control':'no-cache'});res.end(method==='HEAD'?undefined:await fs.promises.readFile(path.join(ROOT,name)));
}catch(e){if(!res.headersSent&&!res.destroyed){if(e.retryAfter)res.setHeader('Retry-After',e.retryAfter);json(res,e.status||500,{error:e.status?e.message:'Erro interno do servidor.',code:e.reason});}else if(!res.writableEnded)res.end();if(!e.status)console.error(JSON.stringify({event:'request_failure',status:500,time:new Date().toISOString()}));}});
server.maxConnections=768;
server.once('error', () => {
  console.error('Falha ao iniciar servidor.');
  process.exit(1);
});
initStorage().then(() => {
  const port = Number(process.env.PORT || 3000);
  const host = process.env.VOXORA_BIND_HOST || '0.0.0.0';
  server.listen(port, host, () => console.log('Voxora disponível na porta ' + server.address().port));
}).catch(error => {
  console.error(error.message === 'Já existe um processo ativo para este banco Voxora.'
    ? error.message : 'Falha ao inicializar Voxora.');
  process.exit(1);
});
