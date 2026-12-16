'use strict';

const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {readFileSync} = require('node:fs');
const {randomBytes, randomUUID} = require('node:crypto');
const {performance} = require('node:perf_hooks');
const {setTimeout:delay} = require('node:timers/promises');
const {isolated, digest} = require('./isolated.cjs');

const stageSeconds = 8;
const tickMs = 100;
const sseCount = 24;
const audience = 512;
const historyCount = 25_000;
const clockTicks = Number(execFileSync('getconf', ['CLK_TCK'], {encoding:'utf8'}));
const bytes = value => +(value / 1024 ** 2).toFixed(1);
const round = value => +value.toFixed(2);

function fixture(socialHistoryCount = historyCount) {
  const users = Array.from({length:audience}, (_, i) =>
    ({id:randomUUID(), username:'qa_actor_' + i, name:'QA ' + i}));
  const tokens = users.map(() => randomBytes(32).toString('hex'));
  const sessions = Object.fromEntries(users.map((user, i) =>
    [digest(tokens[i]), {user:user.id, exp:Date.now() + 600_000}]));
  const group = randomUUID();
  const conversation = randomUUID();
  const messages = count => Array.from({length:count}, (_, i) =>
    ({id:randomUUID(), seq:i + 1, user:users[i % sseCount].id, name:'QA', text:'Mensagem de carga. '.repeat(7), time:i}));
  const voice = Array.from({length:4}, (_, i) =>
    ({id:randomUUID(), type:'voice', name:'Voz ' + i, allowed:[], messages:[]}));
  const text = Array.from({length:2}, (_, i) =>
    ({id:randomUUID(), type:'text', name:'Texto ' + i, allowed:[], messages:messages(100)}));
  const members = users.slice(0, sseCount).map(user => user.id);
  const social = {relationships:{}, blocks:{}, privacy:{}, conversations:{
    [conversation]:{id:conversation, kind:'group', title:'Histórico de carga',
      members:Object.fromEntries(users.map(user => [user.id, 0])), messages:messages(socialHistoryCount)},
  }};
  return {payload:{users, sessions, groups:[{id:group, name:'Voxora QA', members,
    owner:members[0], channels:[...voice, ...text]}], social}, tokens, conversation, group, voice};
}

function usage(pid) {
  const stat = readFileSync('/proc/' + pid + '/stat', 'utf8').split(') ')[1].split(' ');
  const kib = Number(/^VmRSS:\s+(\d+)/m.exec(readFileSync('/proc/' + pid + '/status', 'utf8'))[1]);
  return {cpu:(Number(stat[11]) + Number(stat[12])) / clockTicks, rss:kib * 1024};
}

async function writeState(ctx, conversation, previousWal = null) {
  const {rows} = await ctx.pg.query(`SELECT revision, pg_column_size(payload) AS bytes,
    jsonb_array_length(payload #> ARRAY['social', 'conversations', $1::text, 'messages']) AS messages,
    pg_current_wal_insert_lsn() AS wal,
    pg_wal_lsn_diff(pg_current_wal_insert_lsn(), $2::pg_lsn)::bigint AS wal_bytes
    FROM ${ctx.schema}.voxora_state WHERE id = 1`, [conversation, previousWal]);
  return rows[0];
}

async function measureWrites(server, route, tokens, workers) {
  const counts = {};
  const latencies = [];
  const acknowledged = [];
  const initial = usage(server.pid);
  let peak = initial.rss;
  let next = 0;
  const sampler = setInterval(() => { peak = Math.max(peak, usage(server.pid).rss); }, 100);
  const started = performance.now();
  try {
    await Promise.all(Array.from({length:workers}, async () => {
      while (next < 48) {
        const request = next++;
        const sent = performance.now();
        const text = `Mensagem durável de QA ${workers}/${request}`;
        try {
          const response = await fetch(server.base + route, {
            method:'POST',
            headers:{Cookie:'voxora=' + tokens[request], 'Content-Type':'application/json'},
            body:JSON.stringify({text}), signal:AbortSignal.timeout(15_000),
          });
          if (response.ok) {
            const {message} = await response.json();
            acknowledged.push({text, message});
          } else await response.arrayBuffer();
          counts[response.status] = (counts[response.status] || 0) + 1;
        } catch {
          counts.transport = (counts.transport || 0) + 1;
        }
        latencies.push(performance.now() - sent);
      }
    }));
  } finally { clearInterval(sampler); }
  const seconds = (performance.now() - started) / 1000;
  const end = usage(server.pid);
  latencies.sort((a, b) => a - b);
  const p = q => round(latencies[Math.ceil(q * latencies.length) - 1]);
  return {acknowledged, summary:{workers, seconds:round(seconds), requests:latencies.length, statuses:counts,
    okPerSecond:round((counts[200] || 0) / seconds), p50ms:p(.50), p95ms:p(.95), p99ms:p(.99),
    processCpuPercent:round(100 * (end.cpu - initial.cpu) / seconds), peakRssMiB:bytes(Math.max(peak, end.rss))}};
}

async function runWrites(database) {
  for (const rows of [1_000, historyCount]) {
    const {payload, tokens, conversation} = fixture(rows);
    const route = '/api/social/conversations/' + conversation + '/messages';
    const ctx = await isolated(payload, database);
    try {
      const server = await ctx.start();
      for (const workers of [1, 8, 24]) {
        const before = await writeState(ctx, conversation);
        const {acknowledged, summary} = await measureWrites(server, route, tokens, workers);
        const after = await writeState(ctx, conversation, before.wal);
        const args = [conversation, before.messages];
        const legacy = await ctx.pg.query(`SELECT history.value AS message FROM ${ctx.schema}.voxora_state
          CROSS JOIN LATERAL jsonb_array_elements(payload #> ARRAY['social', 'conversations', $1::text, 'messages'])
            WITH ORDINALITY AS history(value, position)
          WHERE id = 1 AND history.position > $2 ORDER BY history.position`, args);
        const projection = await ctx.pg.query(`SELECT message FROM ${ctx.schema}.voxora_social_messages
          WHERE conversation = $1 AND seq > $2 ORDER BY seq`, args);
        const expected = acknowledged.map(({text, message}) => {
          assert.equal(message.text, text);
          return message;
        }).sort((a, b) => a.seq - b.seq);
        console.log(JSON.stringify({mode:'durable-writes', historyRows:before.messages, ...summary,
          revisionDelta:Number(after.revision) - Number(before.revision),
          projectedRows:projection.rowCount, legacyRows:after.messages - before.messages,
          storedDocumentMiB:bytes(after.bytes), stageWalMiB:bytes(Number(after.wal_bytes))}));
        assert.deepEqual(summary.statuses, {200:summary.requests});
        assert.equal(Number(after.revision) - Number(before.revision), expected.length);
        assert.equal(after.messages - before.messages, expected.length);
        assert.deepEqual(legacy.rows.map(row => row.message), expected);
        assert.deepEqual(projection.rows.map(row => row.message), expected);
      }
    } finally { await ctx.close(); }
  }
}

async function run() {
  const database = process.env.VOXORA_INFRA_TEST_DATABASE_URL;
  assert.ok(database, 'Informe exclusivamente a URL PostgreSQL de QA local.');
  if (process.argv[2] === '--writes') return runWrites(database);
  const {payload, tokens, conversation, group, voice} = fixture();
  const ctx = await isolated(payload, database);
  const controller = new AbortController();
  try {
    const server = await ctx.start({}, process.argv[2]);
    const connections = [];
    let sseDisconnects = 0;
    let sseBytes = 0;
    const headers = i => ({Cookie:'voxora=' + tokens[i]});
    async function call(route, i, body) {
      const options = body ? {method:'POST', body:JSON.stringify(body),
        headers:{...headers(i), 'Content-Type':'application/json'}} : {headers:headers(i)};
      const response = await fetch(server.base + '/api/' + route, {...options, signal:AbortSignal.timeout(5000)});
      await response.arrayBuffer();
      return response.status;
    }
    for (let i = 0; i < sseCount; i++) {
      const id = randomUUID();
      const connection = {client:id, call:randomUUID()};
      connections.push(connection);
      const response = await fetch(server.base + '/api/events?client=' + id,
        {headers:headers(i), signal:AbortSignal.any([controller.signal, AbortSignal.timeout(180_000)])});
      assert.equal(response.status, 200);
      (async () => {
        try {
          for await (const chunk of response.body) sseBytes += chunk.length;
        } catch {}
        if (!controller.signal.aborted) sseDisconnects++;
      })();
      assert.equal(await call('voice', i, {...connection, group, channel:voice[Math.floor(i / 6)].id}), 200);
    }

    const prefix = 'social/conversations/' + conversation + '/messages?limit=40&before=';
    for (let i = 0; i < 50; i++) assert.equal(await call(prefix + (historyCount - 1000), i), 200);
    let next = 0;
    let writes = 0;
    for (const workers of [4, 16, 32, 64, 128, 192]) {
      const counts = {};
      const latencies = [];
      const started = performance.now();
      const initial = usage(server.pid);
      const oldSseBytes = sseBytes;
      const oldDisconnects = sseDisconnects;
      let peak = initial.rss;
      const sampler = setInterval(() => { peak = Math.max(peak, usage(server.pid).rss); }, 100);
      const deadline = started + stageSeconds * 1000;
      try {
        await Promise.all(Array.from({length:workers}, async (_, worker) => {
          await delay(worker * tickMs / workers);
          while (performance.now() < deadline) {
            const tick = performance.now();
            const number = next++;
            let status;
            try {
              if (number % 12 === 0) {
                const actor = writes++ % sseCount;
                status = await call('status', actor, {...connections[actor], muted:!!(Math.floor((writes - 1) / sseCount) % 2)});
              } else {
                const cursor = historyCount - ((number * 173) % (historyCount - 100));
                status = await call(prefix + cursor, number % audience);
              }
            } catch {
              status = 'transport';
            }
            counts[status] = (counts[status] || 0) + 1;
            latencies.push(performance.now() - tick);
            const pause = tickMs - (performance.now() - tick);
            if (pause > 0) await delay(pause);
          }
        }));
      } finally { clearInterval(sampler); }
      const seconds = (performance.now() - started) / 1000;
      const end = usage(server.pid);
      latencies.sort((a, b) => a - b);
      const p = q => round(latencies[Math.ceil(q * latencies.length) - 1]);
      console.log(JSON.stringify({workers, seconds:round(seconds), requests:latencies.length, statuses:counts,
        okPerSecond:round((counts[200] || 0) / seconds), p50ms:p(.50), p95ms:p(.95), p99ms:p(.99),
        processCpuPercent:round(100 * (end.cpu - initial.cpu) / seconds),
        peakRssMiB:bytes(Math.max(peak, end.rss)), sseMiB:bytes(sseBytes - oldSseBytes),
        sseDisconnects:sseDisconnects - oldDisconnects}));
    }
    const projection = await ctx.pg.query('SELECT to_regclass($1) AS name', [ctx.schema + '.voxora_social_messages']);
    if (projection.rows[0].name) {
      const result = await ctx.pg.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
        SELECT message FROM ${ctx.schema}.voxora_social_messages
        WHERE conversation=$1 AND seq < $2 ORDER BY seq DESC LIMIT 41`, [conversation, Math.floor(historyCount / 2)]);
      const plan = result.rows[0]['QUERY PLAN'][0];
      console.log(JSON.stringify({historyRows:historyCount, explain:plan}));
    }
  } finally {
    controller.abort();
    await ctx.close();
  }
}

run().catch(error => {console.error(error.message); process.exitCode = 1;});
