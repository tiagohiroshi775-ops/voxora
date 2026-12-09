'use strict';

const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {randomBytes, randomUUID, scryptSync} = require('node:crypto');
const {readFile} = require('node:fs/promises');
const {join} = require('node:path');
const sharp = require('sharp');
const {decrypt} = require('../security/backup.cjs');
const {isolated} = require('./isolated.cjs');

const password = randomBytes(24).toString('hex');
const key = randomBytes(32);
const backupCli = join(__dirname, '../security/backup.cjs');

function user(username) {
  const salt = randomBytes(16).toString('hex');
  return {id:randomUUID(), username, name:username, salt,
    digest:scryptSync(password, salt, 64).toString('hex')};
}

async function login(base, {username}) {
  const response = await fetch(base + '/api/login', {
    method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({username, password}),
  });
  assert.equal(response.status, 200);
  await response.arrayBuffer();
  const cookie = response.headers.get('set-cookie')?.split(';', 1)[0];
  assert.match(cookie || '', /^voxora=/);
  return cookie;
}

function request(base, path, cookie, options = {}) {
  return fetch(base + path, {...options, headers:{Cookie:cookie, ...options.headers}});
}

async function importBackup({pg, schema}, backup) {
  const imagesSql = await readFile(join(__dirname, '../migrations/001-social-images.sql'), 'utf8');
  await pg.query('BEGIN');
  try {
    // The isolated fixture generates a new schema and a single empty state row.
    await pg.query('SET LOCAL search_path TO ' + schema);
    await pg.query(imagesSql);
    const result = await pg.query('UPDATE voxora_state SET payload=$1, revision=$2 WHERE id=1 AND revision=0',
      [{...backup.payload, sessions:{}}, backup.revision]);
    assert.equal(result.rowCount, 1);
    for (const image of backup.images || []) {
      await pg.query('INSERT INTO voxora_images (id,scope,mime,bytes) VALUES ($1,$2,$3,$4)',
        [image.id, image.scope, image.mime, Buffer.from(image.bytes, 'base64')]);
    }
    await pg.query('COMMIT');
  } catch (error) {
    await pg.query('ROLLBACK');
    throw error;
  }
}

async function run() {
  const database = process.env.BACKUP_TEST_DATABASE_URL;
  if (!database) throw new Error('Informe BACKUP_TEST_DATABASE_URL para PostgreSQL de teste em loopback.');
  const member = user('qa_membro');
  const other = user('qa_outro_membro');
  const outsider = user('qa_visitante');
  const conversation = randomUUID();
  const message = {id:randomUUID(), seq:1, user:member.id, name:member.name, text:'Histórico sintético', time:1};
  const route = '/api/social/conversations/' + conversation;
  const payload = {users:[member, other, outsider], groups:[], sessions:{}, social:{
    relationships:{}, blocks:{}, privacy:{}, conversations:{[conversation]:{
      id:conversation, kind:'group', title:'Conversa de teste', members:{[member.id]:0, [other.id]:0},
      messages:[message],
    }},
  }};
  const source = await isolated(payload, database);
  let target;
  try {
    const original = await source.start();
    const oldCookie = await login(original.base, member);
    const png = await sharp({create:{width:2, height:2, channels:3, background:'#008080'}}).png().toBuffer();
    const upload = await request(original.base, route + '/image', oldCookie, {
      method:'POST', headers:{'Content-Type':'image/png'}, body:png,
    });
    assert.equal(upload.status, 200);
    const {message: uploaded} = await upload.json();
    const originalImage = await request(original.base, uploaded.attachment.url, oldCookie);
    assert.equal(originalImage.status, 200);
    const imageBytes = Buffer.from(await originalImage.arrayBuffer());
    const {rows:[sourceState]} = await source.pg.query('SELECT payload,revision FROM ' + source.schema + '.voxora_state');
    assert.equal(Object.keys(sourceState.payload.sessions).length, 1);

    const file = join(source.dir, 'backup.enc');
    const env = {DATABASE_URL:original.env.DATABASE_URL, VOXORA_BACKUP_KEY:key.toString('hex')};
    execFileSync(process.execPath, [backupCli, 'create', file, '--record-status'], {env});
    execFileSync(process.execPath, [backupCli, 'verify', file], {env:{VOXORA_BACKUP_KEY:env.VOXORA_BACKUP_KEY}});
    const {rows:[status]} = await source.pg.query('SELECT revision FROM ' + source.schema + '.voxora_backup_status');
    assert.equal(status.revision, sourceState.revision);
    const encrypted = await readFile(file);
    assert.equal(encrypted.includes(Buffer.from(message.text)), false);
    const backup = decrypt(encrypted, key);
    assert.equal(backup.revision, sourceState.revision);
    assert.deepEqual(backup.payload, {...sourceState.payload, sessions:{}});
    assert.deepEqual(backup.images, [{id:uploaded.attachment.id, scope:conversation,
      mime:'image/png', bytes:imageBytes.toString('base64')}]);

    target = await isolated({users:[], groups:[], sessions:{}}, database);
    await importBackup(target, backup);
    const restored = await target.start();
    const oldSession = await request(restored.base, '/api/state', oldCookie);
    assert.equal(oldSession.status, 401);
    await oldSession.arrayBuffer();
    const cookie = await login(restored.base, member);
    const page = await request(restored.base, route + '/messages?limit=1', cookie);
    assert.equal(page.status, 200);
    assert.deepEqual(await page.json(), {messages:[uploaded], nextBefore:uploaded.seq});
    const previous = await request(restored.base, route + '/messages?limit=1&before=' + uploaded.seq, cookie);
    assert.equal(previous.status, 200);
    assert.deepEqual(await previous.json(), {messages:[message], nextBefore:null});
    const content = await request(restored.base, uploaded.attachment.url, cookie);
    assert.equal(content.status, 200);
    assert.equal(content.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await content.arrayBuffer()), imageBytes);
    const rejectedImage = await request(restored.base, uploaded.attachment.url, await login(restored.base, outsider));
    assert.equal(rejectedImage.status, 404);
    await rejectedImage.arrayBuffer();
    console.log('Backup criptografado e restaurado em schemas isolados; projeção, imagem, sessão e autorização verificadas.');
  } finally {
    await Promise.all([source.close(), target?.close()]);
  }
}

run().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
