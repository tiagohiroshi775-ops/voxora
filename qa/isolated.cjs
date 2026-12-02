'use strict';

const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {randomBytes, createHash} = require('node:crypto');
const {once} = require('node:events');
const {mkdtemp, rm, writeFile} = require('node:fs/promises');
const {createServer} = require('node:net');
const {tmpdir} = require('node:os');
const {join, dirname, resolve} = require('node:path');
const {setTimeout:delay} = require('node:timers/promises');
const {Client} = require('pg');

function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

async function freePort() {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  return port;
}

async function isolated(payload, database) {
  const dir = await mkdtemp(join(tmpdir(), 'voxora-infrastructure-'));
  const schema = 'infra_test_' + randomBytes(8).toString('hex');
  let connectionString = '';
  let pg;
  const servers = new Set();

  async function close() {
    await Promise.all([...servers].map(server => server.stop()));
    try {
      if (pg) {
        if (connectionString) await pg.query('DROP SCHEMA ' + schema + ' CASCADE');
        await pg.end();
      }
    } finally {
      await rm(dir, {recursive:true, force:true});
    }
  }

  try {
    if (database) {
      const url = new URL(database);
      assert.equal(url.protocol, 'postgresql:');
      assert.equal(url.hostname, '127.0.0.1');
      assert.equal(url.pathname, '/voxora_test');
      assert.equal(url.username, 'voxora_test');
      assert.equal(url.search, '');
      pg = new Client({connectionString:url.href, connectionTimeoutMillis:5000});
      await pg.connect();
      await pg.query('CREATE SCHEMA ' + schema);
      url.searchParams.set('options', '-c search_path=' + schema);
      connectionString = url.href;
      await pg.query('CREATE TABLE ' + schema + '.voxora_state (id integer PRIMARY KEY, payload jsonb NOT NULL, revision bigint NOT NULL DEFAULT 0)');
      await pg.query('INSERT INTO ' + schema + '.voxora_state VALUES (1,$1,0)', [payload]);
    } else await writeFile(join(dir, 'db.json'), JSON.stringify(payload), {mode:0o600});
  } catch (error) {
    await close();
    throw error;
  }

  async function start(config = {}, entry = join(__dirname, '../server.js')) {
    entry = resolve(entry);
    const port = await freePort();
    const base = 'http://127.0.0.1:' + port;
    const env = {...config, PATH:process.env.PATH, PORT:String(port), DATA_DIR:dir,
      DATABASE_URL:connectionString, VOXORA_BIND_HOST:'127.0.0.1'};
    const child = spawn(process.execPath, ['--require', join(__dirname, 'loopback.cjs'), entry], {cwd:dirname(entry), env, stdio:['ignore','ignore','pipe']});
    const closed = once(child, 'close');
    let stderr = '';
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4000); });
    const server = {base, env, pid:child.pid, async stop() {
      child.kill();
      await closed;
      servers.delete(server);
    }};
    servers.add(server);
    for (let tries = 0; tries < 250 && child.exitCode === null; tries++) {
      const response = await fetch(base + '/healthz').catch(() => null);
      if (response?.ok) {
        await response.arrayBuffer();
        return server;
      }
      await response?.arrayBuffer();
      await delay(40);
    }
    await server.stop();
    throw Error('Servidor de teste indisponível. ' + stderr);
  }

  return {dir, pg, schema, start, close};
}

module.exports = {isolated, digest};
