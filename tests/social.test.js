'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {spawn, execFileSync} = require('node:child_process');
const {once} = require('node:events');
const {mkdtemp, readFile, rm} = require('node:fs/promises');
const {createServer} = require('node:net');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {setTimeout: delay} = require('node:timers/promises');
const {randomBytes, randomUUID} = require('node:crypto');
const sharp = require('sharp');
const {Client} = require('pg');
const {decrypt} = require('../security/backup.cjs');

// Set only to a disposable local PostgreSQL database. Exercise the same contract with both stores.
const database = process.env.VOXORA_SOCIAL_TEST_DATABASE_URL;
const modes = database ? ['arquivo', 'PostgreSQL'] : ['arquivo'];

async function freePort() {
  const probe = createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  return port;
}

async function start(dir, connectionString) {
  const port = await freePort();
  const base = 'http://127.0.0.1:' + port;
  const child = spawn(process.execPath, ['server.js'], {
    cwd: join(__dirname, '..'),
    env: {...process.env, RENDER:'', DATABASE_URL:connectionString, DATA_DIR:dir, PORT:String(port)},
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  const closed = once(child, 'close');
  let stderr = '';
  child.stderr.on('data', bytes => { stderr += bytes; });
  async function stop() {
    child.kill();
    await closed;
  }
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) break;
    const response = await fetch(base + '/healthz').catch(() => null);
    if (response?.ok) return {base, stop};
    await delay(50);
  }
  await stop();
  throw Error('Servidor não iniciou: ' + stderr);
}

function api(base) {
  return async (path, actor, options = {}) => {
    const {body, bytes, mime, headers, method} = options;
    const response = await fetch(base + '/api/' + path, {
      method: method || (body || bytes ? 'POST' : 'GET'),
      headers: {...(actor && {Cookie:actor.cookie}),
        ...(body && {'Content-Type':'application/json'}), ...(mime && {'Content-Type':mime}), ...headers},
      body: bytes || (body && JSON.stringify(body)),
    });
    const type = response.headers.get('content-type') || '';
    const result = type.startsWith('application/json') ? await response.json() :
      Buffer.from(await response.arrayBuffer());
    return {status:response.status, result, type, cookie:response.headers.get('set-cookie')?.split(';')[0]};
  };
}

async function stream(base, actor) {
  const controller = new AbortController();
  const response = await fetch(base + '/api/events?client=' + randomUUID(), {
    headers:{Cookie:actor.cookie}, signal:controller.signal,
  });
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  return {
    close: () => controller.abort(),
    async next(event) {
      const timer = setTimeout(() => controller.abort(), 5_000);
      try {
        for (;;) {
          const index = buffer.indexOf('\n\n');
          if (index >= 0) {
            const entry = buffer.slice(0, index);
            buffer = buffer.slice(index + 2);
            if (entry.startsWith('event: ' + event + '\n')) return JSON.parse(entry.split('\ndata: ')[1]);
            continue;
          }
          const chunk = await reader.read();
          assert.equal(chunk.done, false);
          buffer += decoder.decode(chunk.value, {stream:true});
        }
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

for (const mode of modes) {
  test('frente social e persistência em ' + mode, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'voxora-social-'));
    const usePg = mode === 'PostgreSQL';
    let server;
    let pg;
    let connectionString = '';
    let schema;
    const old = {users:[], groups:[], sessions:{}, legacyMarker:'preservado'};
    const streams = [];
    t.after(async () => {
      for (const connection of streams) connection.close();
      await server?.stop();
      if (pg) {
        if (schema) await pg.query('DROP SCHEMA ' + schema + ' CASCADE');
        await pg.end();
      }
      await rm(dir, {recursive:true, force:true});
    });
    if (usePg) {
      const url = new URL(database);
      assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname));
      pg = new Client({connectionString:database});
      await pg.connect();
      schema = 'social_test_' + randomBytes(8).toString('hex');
      await pg.query('CREATE SCHEMA ' + schema);
      url.searchParams.set('options', '-c search_path=' + schema);
      connectionString = url.href;
      await pg.query('CREATE TABLE ' + schema +
        '.voxora_state (id integer PRIMARY KEY, payload jsonb NOT NULL, revision bigint NOT NULL DEFAULT 0)');
      await pg.query('INSERT INTO ' + schema + '.voxora_state VALUES (1,$1,7)', [old]);
    }
    server = await start(dir, connectionString);
    let request = api(server.base);
    const post = (path, actor, body) => request(path, actor, {body});
    const social = (path, actor, body) => request('social/' + path, actor, {body});
    const expect = async (response, status = 200) => {
      const actual = await response;
      assert.equal(actual.status, status, JSON.stringify(actual.result).slice(0, 300));
      return actual.result;
    };
    async function register(username) {
      const {cookie, result, status} = await post('register', null, {username,password:'senha-teste-123'});
      assert.equal(status, 200);
      return {cookie,id:result.me.id};
    }
    const [a,b,c,d] = await Promise.all(['amanda','bruna','carla','diego'].map(register));
    const relationship = (actor, target, action) => social('relationships', actor, {user:target.id, action});
    await expect(social('users?q=br', null), 401);
    const found = await expect(social('users?q=BRU',a));
    assert.deepEqual(found.users, [{id:b.id,username:'bruna',name:'bruna',online:false}]);
    await expect(social('users?q=%25',a), 400);
    const receiver = await stream(server.base,b);
    streams.push(receiver);
    await receiver.next('ready');
    assert.equal((await expect(social('users?q=br',a))).users[0].online,false);
    await expect(relationship(c,a,'request'));
    await expect(relationship(a,c,'decline'));
    await expect(relationship(c,a,'request'),429);
    assert.deepEqual((await expect(social('relationships',a))).relationships,[]);
    await expect(relationship(a,b,'request'));
    await expect(relationship(a,b,'accept'),404);
    await expect(relationship(c,b,'accept'),404);
    await expect(relationship(b,a,'accept'));
    assert.equal((await expect(social('users?q=br',a))).users[0].online,true);
    await expect(social('presence',b,{visibility:'hidden'}));
    assert.equal((await expect(social('users?q=br',a))).users[0].online,false);
    assert.equal((await expect(social('presence',b))).visibility,'hidden');
    await expect(relationship(a,c,'request'));
    await expect(relationship(c,a,'accept'));
    const open = () => social('conversations',a,{kind:'direct',participants:[b.id]});
    const [direct, duplicate] = await Promise.all([open(),open()].map(answer => expect(answer)));
    assert.equal(direct.conversation.id,duplicate.conversation.id);
    const path = 'conversations/' + direct.conversation.id;
    await expect(social(path + '/messages',d),404);
    await expect(social(path + '/messages',d,{text:'IDOR'}),404);
    await expect(social(path + '/read',d,{through:1}),404);
    await expect(request('social/' + path + '/messages',a,{body:{text:'CSRF'},
      headers:{Origin:'https://other.invalid'}}),403);
    const first = (await expect(social(path + '/messages',a,{text:'primeira'}))).message;
    assert.equal((await receiver.next('social-message')).message.id, first.id);
    assert.equal((await receiver.next('social-notification')).id,first.id);
    const second = (await expect(social(path + '/messages',a,{text:'segunda'}))).message;
    assert.equal((await expect(social(path,b))).conversation.unread,2);
    await expect(social(path + '/read',b,{through:3}),400);
    await expect(social(path + '/read',b,{through:2}));
    assert.equal((await expect(social(path + '/read',b,{through:1}))).lastRead,2);
    assert.deepEqual((await expect(social('notifications',b))).notifications,[]);
    const page = await expect(social(path + '/messages?limit=1',b));
    assert.equal(page.messages[0].id,second.id);
    const next = await expect(social(path + '/messages?limit=1&before=' + page.nextBefore,b));
    assert.equal(next.messages[0].id,first.id);
    assert.equal(next.nextBefore,null);

    const group = (await expect(social('conversations',a,
      {kind:'group', title:'Trio', participants:[b.id,c.id]}))).conversation;
    const groupPath = 'conversations/' + group.id;
    assert.equal(group.owner, a.id);
    await expect(social(groupPath + '/leave',a,{}),409);
    await expect(social(groupPath + '/owner',d,{user:b.id}),404);
    await expect(social(groupPath + '/owner',b,{user:c.id}),403);
    await expect(social(groupPath + '/owner',a,{user:d.id}),400);
    assert.equal((await expect(social(groupPath + '/owner',a,{user:b.id}))).conversation.owner,b.id);
    await expect(social(groupPath + '/messages',c,{text:'Olá grupo'}));
    await expect(social(groupPath + '/leave',c,{}));
    await expect(social(groupPath + '/messages',c),404);
    await expect(social(groupPath + '/messages',d),404);
    await expect(relationship(b,a,'remove'));
    await expect(social(path + '/messages',a,{text:'sem amizade'}),403);
    await expect(relationship(b,a,'block'));
    assert.deepEqual((await expect(social('users?q=br',a))).users,[]);
    await expect(social(path + '/messages',a),404);
    await expect(social(groupPath + '/messages',a,{text:'bloqueio no grupo'}),403);
    await expect(relationship(b,a,'unblock'));
    await expect(relationship(b,a,'request'));
    await expect(relationship(a,b,'accept'));

    const sample = sharp({create:{width:3,height:3,channels:3,background:'#2468ac'}});
    const png = await sample.clone().png().toBuffer();
    const upload = (route, actor, mime, bytes) =>
      request('social/' + route,actor,{mime,bytes});
    const groupIcon = 'artwork/conversation/' + group.id + '/icon';
    await expect(upload(groupIcon,a,'image/png',png),403);
    await expect(upload(groupIcon,c,'image/png',png),404);
    const icon = (await expect(upload(groupIcon,b,'image/png',png))).artwork.icon;
    assert.equal((await request('social/images/' + icon.id,a)).status,200);
    await expect(request('social/images/' + icon.id,c),404);
    const replacement = (await expect(upload(groupIcon,b,'image/png',png))).artwork.icon;
    assert.notEqual(replacement.id,icon.id);
    await expect(request('social/images/' + icon.id,a),404);
    await expect(social(groupIcon + '?remove=1',b,{}));
    await expect(request('social/images/' + replacement.id,a),404);
    const imagePath = path + '/image';
    await expect(upload(imagePath,d,'image/png',png),404);
    await expect(upload(imagePath,b,'image/svg+xml',Buffer.from('<svg/>')),415);
    await expect(upload(imagePath,b,'image/jpeg',png),400);
    await expect(upload(imagePath,b,'image/png',png.subarray(0,28)),400);
    await expect(upload(imagePath,b,'image/png',Buffer.alloc(5 * 1024 * 1024 + 1)),413);

    const attachments = [];
    for (const format of ['png','jpeg','webp','gif']) {
      const bytes = format === 'gif' ? await sharp(Buffer.from([
        255, 0, 0, 255, 0, 0, 0, 0, 255, 0, 0, 255,
      ]), {raw:{width:2,height:2,channels:3,pageHeight:1}}).gif({delay:[70,120]}).toBuffer() :
        await sample.clone().toFormat(format).toBuffer();
      const result = await expect(upload(imagePath,c,'image/' + format,bytes),404);
      assert.ok(result.error);
      const uploaded = await expect(upload(imagePath,b,'image/' + format,
        format === 'png' ? Buffer.concat([bytes,Buffer.from('<script>bad</script>')]) : bytes));
      const attachment = uploaded.message.attachment;
      const route = attachment.url.slice('/api/'.length);
      const downloaded = await request(route,a);
      assert.equal(downloaded.status,200);
      assert.equal(downloaded.type,'image/' + format);
      const metadata = await sharp(downloaded.result).metadata();
      assert.equal(metadata.format,format);
      if (format === 'gif') {
        assert.equal(metadata.pages,2);
        assert.deepEqual(metadata.delay,[70,120]);
      }
      assert.equal(downloaded.result.includes(Buffer.from('<script>')),false);
      await expect(request(route,d),404);
      attachments.push(attachment);
    }

    const community = (await expect(post('groups',a,{name:'Servidor de teste'}))).state.groups[0];
    await expect(post('invite',b,{code:community.code}));
    const members = (await expect(request('state',a))).groups[0].members;
    assert.equal(members.find(member => member.id === b.id).online,false);
    const privateChannel = await expect(post('channels',a,
      {group:community.id,name:'Reservado',type:'text',private:true}));
    const room = privateChannel.state.groups[0].channels.find(entry => entry.id === privateChannel.channel);
    const channelImage = 'channel-image?group=' + community.id + '&channel=' + room.id;
    await expect(upload(channelImage,b,'image/png',png),403);
    const channelFile = (await expect(upload(channelImage,c,'image/png',png),404)).error;
    assert.ok(channelFile);
    const posted = (await expect(upload(channelImage,a,'image/png',png))).message;
    const channelDownload = posted.attachment.url.slice('/api/'.length);
    await expect(request(channelDownload,b),404);
    await expect(post('invite',b,{code:room.code}));
    await expect(request(channelDownload,b));
    const wide = await sharp({create:{width:4097,height:1,channels:3,background:'#ffffff'}}).png().toBuffer();
    await expect(upload(channelImage,a,'image/png',wide),400);
    assert.equal((await expect(request('state',b))).groups[0].channels.find(entry => entry.id === room.id)
      .messages.at(-1).attachment.id,posted.attachment.id);

    for (let i = 0; i < 31; i++) {
      const status = (await social(groupPath + '/messages',d,{text:'sem acesso'})).status;
      assert.equal(status,404);
    }
    for (let i = 0; i < 28; i++) await expect(social(path + '/messages',a,{text:'mensagem ' + i}));
    await expect(social(path + '/messages',a,{text:'limitada'}),429);

    receiver.close();
    await server.stop();
    server = await start(dir,connectionString);
    request = api(server.base);
    const restored = await expect(social(path + '/messages?limit=100',a));
    assert.equal(restored.messages.length,34);
    assert.equal((await expect(social(path,b))).conversation.lastRead,2);
    assert.equal((await expect(social(groupPath,b))).conversation.owner,b.id);
    assert.equal((await expect(social('notifications',a))).notifications.length,5);
    assert.equal((await expect(social('presence',b))).visibility,'hidden');
    for (const attachment of attachments) {
      const restored = await request(attachment.url.slice('/api/'.length),a);
      assert.equal(restored.result.length,attachment.size);
    }
    await expect(request(channelDownload,b));

    if (usePg) {
      const result = await pg.query('SELECT payload FROM ' + schema + '.voxora_state WHERE id=1');
      assert.equal(result.rows[0].payload.legacyMarker,'preservado');
      assert.equal(result.rows[0].payload.localImages,undefined);
      const images = await pg.query('SELECT count(*)::int AS total FROM ' + schema + '.voxora_images');
      assert.equal(images.rows[0].total,5);
      const key = randomBytes(32);
      const file = join(dir,'backup.enc');
      const env = {...process.env, DATABASE_URL:connectionString, VOXORA_BACKUP_KEY:key.toString('hex')};
      const cli = mode => execFileSync(process.execPath,[join(__dirname,'../security/backup.cjs'),mode,file],
        {env,stdio:'pipe'});
      cli('create');
      cli('verify');
      const backup = decrypt(await readFile(file),key);
      assert.equal(backup.images.length,5);
      assert.deepEqual(backup.payload.sessions,{});
      assert.equal(backup.payload.social.conversations[direct.conversation.id].messages.length,34);

      // A storage error between the state update and the blob insert rolls back both.
      await pg.query('ALTER TABLE ' + schema +
        '.voxora_images ADD CONSTRAINT reject_new_images CHECK (false) NOT VALID');
      await expect(upload(imagePath,a,'image/png',png),503);
      const rollback = await pg.query('SELECT payload FROM ' + schema + '.voxora_state WHERE id=1');
      assert.equal(rollback.rows[0].payload.social.conversations[direct.conversation.id].messages.length,34);
      const afterFailure = await pg.query('SELECT count(*)::int AS total FROM ' + schema + '.voxora_images');
      assert.equal(afterFailure.rows[0].total,5);
    }
  });
}
