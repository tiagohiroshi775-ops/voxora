'use strict';

const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {randomBytes} = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {Client} = require('pg');
const {decrypt} = require('../security/backup.cjs');
const {runIsolated} = require('./run-isolated.cjs');

async function main() {
  const source = new URL(process.env.BACKUP_TEST_DATABASE_URL);
  assert.equal(source.protocol, 'postgresql:');
  assert.equal(source.hostname, '127.0.0.1');
  assert.equal(source.pathname, '/voxora_test');
  assert.equal(source.username, 'voxora_test');
  assert.equal(source.search, '');
  const db = new Client({connectionString: source.href});
  const target = new URL(source);
  const targetName = 'voxora_restore_' + randomBytes(6).toString('hex');
  target.pathname = '/' + targetName;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voxora-backup-ci-'));
  const file = path.join(dir, 'data.enc');
  const key = randomBytes(32);
  const credentials = {username: 'backup_test_user', password: 'test-only-password'};
  let createdTarget = false;

  async function request(env, endpoint, {body, cookie} = {}) {
    return fetch(env.VOXORA_TEST_ORIGIN + '/api/' + endpoint, {
      method: body ? 'POST' : 'GET',
      headers: {...(body && {'Content-Type': 'application/json'}), ...(cookie && {Cookie: cookie})},
      body: body && JSON.stringify(body),
    });
  }

  try {
    await db.connect();
    const existing = await db.query("SELECT to_regclass('public.voxora_state') AS state");
    assert.equal(existing.rows[0].state, null, 'Use a fresh, disposable source database');
    let groupId, oldCookie;
    await runIsolated(async env => {
      const signup = await request(env, 'register', {body: credentials});
      assert.equal(signup.status, 200);
      oldCookie = signup.headers.get('set-cookie').split(';')[0];
      const group = await request(env, 'groups', {body: {name: 'Backup test group'}, cookie: oldCookie});
      assert.equal(group.status, 200);
      groupId = (await group.json()).state.groups[0].id;
    }, source.href);

    const original = (await db.query('SELECT payload, revision FROM voxora_state WHERE id = 1')).rows[0];
    assert.ok(Object.keys(original.payload.sessions).length > 0);
    assert.ok(Number(original.revision) > 0);
    const env = {...process.env, DATABASE_URL: source.href, VOXORA_BACKUP_KEY: key.toString('hex')};
    for (const mode of ['create', 'verify']) {
      execFileSync(process.execPath, [path.join(__dirname, '../security/backup.cjs'), mode, file], {env, stdio: 'inherit'});
    }
    const encrypted = fs.readFileSync(file);
    assert.ok(!encrypted.includes(Buffer.from(credentials.username)));
    assert.throws(() => decrypt(encrypted, randomBytes(32)));
    const restored = decrypt(encrypted, key);
    assert.equal(restored.revision, original.revision);
    assert.deepEqual(restored.payload, {...original.payload, sessions: {}});

    await db.query(`CREATE DATABASE ${targetName}`);
    createdTarget = true;
    const recovery = new Client({connectionString: target.href});
    await recovery.connect();
    try {
      await recovery.query('CREATE TABLE voxora_state (id integer PRIMARY KEY CHECK (id=1), payload jsonb NOT NULL, revision bigint NOT NULL DEFAULT 0)');
      await recovery.query('INSERT INTO voxora_state VALUES (1, $1::jsonb, $2)', [JSON.stringify(restored.payload), restored.revision]);
    } finally {
      await recovery.end();
    }

    await runIsolated(async env => {
      assert.equal((await request(env, 'state', {cookie: oldCookie})).status, 401);
      const login = await request(env, 'login', {body: credentials});
      assert.equal(login.status, 200);
      assert.ok((await login.json()).groups.some(group => group.id === groupId));
    }, target.href);
    console.log('PostgreSQL: encrypted backup restored in a separate database; login and group recovered, old session rejected.');
  } finally {
    try {
      if (createdTarget) await db.query(`DROP DATABASE ${targetName}`);
    } finally {
      await db.end();
      fs.rmSync(dir, {recursive: true, force: true});
    }
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
