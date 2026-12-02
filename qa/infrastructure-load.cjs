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

function fixture() {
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
      members:Object.fromEntries(users.map(user => [user.id, 0])), messages:messages(historyCount)},
  }};
  return {payload:{users, sessions, groups:[{id:group, name:'Voxora QA', members,
    owner:members[0], channels:[...voice, ...text]}], social}, tokens, conversation, group, voice};
}

function usage(pid) {
  const stat = readFileSync('/proc/' + pid + '/stat', 'utf8').split(') ')[1].split(' ');
  const kib = Number(/^VmRSS:\s+(\d+)/m.exec(readFileSync('/proc/' + pid + '/status', 'utf8'))[1]);
  return {cpu:(Number(stat[11]) + Number(stat[12])) / clockTicks, rss:kib * 1024};
}

async function run() {
  const database = process.env.VOXORA_INFRA_TEST_DATABASE_URL;
  assert.ok(database, 'Informe exclusivamente a URL PostgreSQL de QA local.');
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
      connections.push(id);
      const response = await fetch(server.base + '/api/events?client=' + id,
        {headers:headers(i), signal:AbortSignal.any([controller.signal, AbortSignal.timeout(180_000)])});
      assert.equal(response.status, 200);
      (async () => {
        try {
          for await (const chunk of response.body) sseBytes += chunk.length;
        } catch {}
        if (!controller.signal.aborted) sseDisconnects++;
      })();
      assert.equal(await call('voice', i, {client:id, group, channel:voice[Math.floor(i / 6)].id}), 200);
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
                status = await call('status', actor, {client:connections[actor], muted:!!(Math.floor((writes - 1) / sseCount) % 2)});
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
