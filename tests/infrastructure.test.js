'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID, scryptSync, randomBytes, createHmac} = require('node:crypto');
const {execFileSync} = require('node:child_process');
const {join} = require('node:path');
const {setTimeout:delay} = require('node:timers/promises');
const sharp = require('sharp');
const {isolated, digest} = require('../qa/isolated.cjs');

const password = 'isolated-only-test';
const salt = 'test-fixture-salt';
const hash = scryptSync(password, salt, 64).toString('hex');
const recovery = '01886DF94F58416C120A3422';
const backupKey = randomBytes(32).toString('hex');

function actor(username, useMfa = false) {
  return {id:randomUUID(), username, name:username, salt, digest:hash,
    ...(useMfa && {totp:{recovery:[digest(recovery)]}})};
}

const fixtureSession = () => randomBytes(32).toString('hex');

for (const database of ['', process.env.VOXORA_INFRA_TEST_DATABASE_URL].filter(x => x !== undefined)) {
  test('infraestrutura, autorização e quotas em ' + (database ? 'PostgreSQL' : 'arquivo'), async t => {
    const admin = actor('operador-privado', true);
    const ordinary = actor('usuario-privado', true);
    const third = actor('membro-privado');
    const tokens = [fixtureSession(), fixtureSession(), fixtureSession()];
    const group = randomUUID();
    const text = randomUUID();
    const voice = randomUUID();
    const conversation = randomUUID();
    const users = [admin, ordinary, third];
    const payload = {users, sessions:Object.fromEntries(tokens.map((token, i) =>
      [digest(token), {user:users[i].id, exp:Date.now() + 3600_000, secondFactor:i === 1}])),
    groups:[{id:group, name:'Grupo privado', owner:admin.id, members:users.map(user => user.id), channels:[
      {id:text, name:'Texto', type:'text', owner:admin.id, allowed:[], messages:[]},
      {id:voice, name:'Voz', type:'voice', owner:admin.id, allowed:[], messages:[]},
    ]}], social:{relationships:{}, blocks:{}, privacy:{}, conversations:{
      [conversation]:{id:conversation, kind:'group', members:Object.fromEntries(users.map(user => [user.id,0])),
        messages:[{id:randomUUID(), seq:1, name:ordinary.name, user:ordinary.id, text:'legado', time:1}]},
    }}};
    const ctx = await isolated(payload, database);
    t.after(() => ctx.close());
    const png = await sharp({create:{width:2,height:2,channels:3,background:'#008080'}}).png().toBuffer();
    const bytes = (await sharp(png).rotate().png().toBuffer()).length;
    const config = {VOXORA_ADMIN_USER_IDS:admin.id, VOXORA_USER_IMAGE_BYTES:String(bytes),
      VOXORA_GROUP_IMAGE_BYTES:String(bytes),
      TURN_URL:'turn:qa.invalid:3478?transport=udp,turns:qa.invalid:5349?transport=tcp',
      TURN_SHARED_SECRET:'temporary-test-turn-secret', TURN_USERNAME:'unused', TURN_CREDENTIAL:'unused'};
    let server = await ctx.start(config);
    const request = (path, token, options = {}) => fetch(server.base + path, {...options,
      headers:{...(token && {Cookie:'voxora=' + token}), ...options.headers}});
    const post = (path, token, body) => request('/api/' + path, token, {
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body),
    });
    async function status(response, expected) {
      const result = await response;
      assert.equal(result.status, expected, result.url);
      await result.arrayBuffer();
      return result;
    }

    for (const path of ['/admin','/admin/dashboard.css','/admin/dashboard.js','/api/admin/metrics','/api/admin','/api/admin/other']) {
      await status(request(path), 401);
      await status(request(path, tokens[1], {headers:{'X-Admin':'true','X-User-ID':admin.id}}), 403);
      await status(request(path, tokens[0]), 403);
    }
    const challenge = await post('login', null, {username:admin.username, password});
    assert.deepEqual(await challenge.json(), {twoFactorRequired:true});
    const login = await status(post('login', null, {username:admin.username, password, code:recovery}), 200);
    const token = /^voxora=([^;]+)/.exec(login.headers.get('set-cookie'))[1];
    assert.equal((await status(request('/admin', token), 200)).headers.get('cache-control'), 'no-store');
    await status(request('/admin/dashboard.js', token), 200);
    await status(request('/admin/dashboard.css', token), 200);
    await status(request('/api/ice'), 401);
    const {iceServers} = await (await request('/api/ice', token)).json();
    const turn = iceServers.at(-1);
    assert.deepEqual(turn.urls, config.TURN_URL.split(','));
    assert.equal(turn.credential, createHmac('sha1', config.TURN_SHARED_SECRET).update(turn.username).digest('base64'));
    assert.ok(Number(turn.username) - Date.now() / 1000 > 3500);
    for (let i = 0; i < 29; i++) await status(request('/api/ice', token), 200);
    assert.ok(Number((await status(request('/api/ice', token), 429)).headers.get('retry-after')) > 0);
    await status(post('admin/metrics', token, {}), 405);
    assert.equal((await (await request('/api/admin/metrics', token)).json()).backups.status, 'unknown');
    if (database) {
      await assert.rejects(ctx.start(config), /processo ativo/);
      execFileSync(process.execPath, [join(__dirname,'../security/backup.cjs'), 'create',
        join(ctx.dir,'test.enc'), '--record-status'], {env:{...server.env, VOXORA_BACKUP_KEY:backupKey}});
    }

    const id = randomUUID();
    const call = randomUUID();
    const controller = new AbortController();
    const events = await request('/api/events?client=' + id, token, {signal:controller.signal});
    assert.equal(events.status, 200);
    t.after(() => controller.abort());
    await status(post('voice', token, {client:id, call, group, channel:voice}), 200);
    await status(post('status', token, {client:id, call, screen:true, camera:true}), 200);
    const metrics = await request('/api/admin/metrics', token);
    const sample = await metrics.json();
    assert.deepEqual(sample.users, {registered:3, online:1});
    assert.deepEqual(sample.realtime, {connections:1,calls:1,participants:1,screens:1,cameras:1});
    assert.equal(sample.backups.status, database ? 'verified' : 'unknown');
    assert.ok(sample.process.rssBytes > 0 && sample.process.requests > 0);
    assert.ok(!JSON.stringify(sample).includes(admin.username));
    assert.ok(!JSON.stringify(sample).includes(token));
    controller.abort();
    let disconnected;
    for (let i = 0; i < 50; i++) {
      disconnected = (await (await request('/api/admin/metrics', token)).json()).realtime;
      if (disconnected.connections === 0) break;
      await delay(20);
    }
    assert.deepEqual(disconnected, {connections:0,calls:0,participants:0,screens:0,cameras:0});

    const messages = '/api/social/conversations/' + conversation + '/messages';
    const added = await post(messages.slice(5), tokens[0], {text:'novo'});
    assert.equal((await added.json()).message.seq, 2);
    const page = await (await request(messages + '?limit=1', tokens[0])).json();
    assert.equal(page.messages[0].text, 'novo');
    assert.equal((await (await request(messages + '?limit=1&before=' + page.nextBefore, tokens[0])).json())
      .messages[0].text, 'legado');

    const route = '/api/social/channel-image?group=' + group + '&channel=' + text;
    const upload = (path, token) => request(path, token, {
      method:'POST', headers:{'Content-Type':'image/png'}, body:png,
    });
    const directImage = messages.replace(/messages$/, 'image');
    const artwork = '/api/social/artwork/server/' + group;
    const results = await Promise.all([upload(route, tokens[0]), upload(route, tokens[1])]);
    const accepted = results.find(response => response.status === 200);
    const owner = tokens[results.indexOf(accepted)];
    const other = tokens[results.indexOf(accepted) ^ 1];
    const file = (await accepted.json()).message.attachment;
    await status(Promise.resolve(results.find(response => response.status !== 200)), 413);
    await status(upload(directImage, owner), 413);
    await server.stop();
    server = await ctx.start(config);
    await status(upload(route, other), 413);
    await status(upload(directImage, owner), 413);
    await status(upload(artwork + '/icon', token), 413);
    await status(post('delete-channel', token, {group, channel:text}), 200);
    await status(request(file.url, token), 404);
    const iconResponse = await upload(artwork + '/icon', token);
    assert.equal(iconResponse.status, 200);
    const icon = (await iconResponse.json()).artwork.icon;
    assert.equal(Object.hasOwn(icon, 'uploader'), false);
    await status(request(icon.url, tokens[1]), 200);
    await status(upload(artwork + '/banner', token), 413);
    await status(upload(directImage, token), 413);
    await server.stop();
    server = await ctx.start(config);
    await status(upload(artwork + '/banner', token), 413);
    const replacementResponse = await upload(artwork + '/icon', token);
    assert.equal(replacementResponse.status, 200);
    const replacement = (await replacementResponse.json()).artwork.icon;
    assert.notEqual(replacement.id, icon.id);
    await status(request(icon.url, token), 404);
    assert.equal((await (await request('/api/state', token)).json()).groups[0].artwork.icon.id, replacement.id);
    await status(post(artwork.slice(5) + '/icon?remove=1', token, {}), 200);
    await status(request(replacement.url, token), 404);
    await status(upload(directImage, owner), 200);
    await status(post('logout', token, {}), 200);
    await status(request('/api/admin/metrics', token), 401);
  });
}
