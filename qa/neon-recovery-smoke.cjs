'use strict';

const {spawn} = require('node:child_process');
const {createHash, randomBytes} = require('node:crypto');
const {once} = require('node:events');
const {mkdtemp, rmdir} = require('node:fs/promises');
const {createRequire} = require('node:module');
const {tmpdir} = require('node:os');
const {join, resolve} = require('node:path');

const project = createRequire(resolve('package.json'));
const {Client} = project('pg');
const {visible} = project('./social/state.js');
const recoveryHost = 'ep-divine-sunset-bb7nh3yt.c-15.us-east-1.aws.neon.tech';
const source = 'public';
const schema = 'voxora_recovery_qa_' + randomBytes(8).toString('hex');
const tables = [
  'voxora_state', 'voxora_images', 'voxora_social_messages',
  'voxora_infrastructure_migrations', 'voxora_backup_status',
];
const digest = value => createHash('sha256').update(value).digest('hex');
const token = () => randomBytes(32).toString('hex');

class CheckFailed extends Error {}
function check(condition, message) {
  if (!condition) throw new CheckFailed(message);
}

function connection() {
  const secret = process.env.VOXORA_RECOVERY_DATABASE_URL;
  check(secret, 'Secret VOXORA_RECOVERY_DATABASE_URL indisponível.');
  let url;
  try { url = new URL(secret); } catch { throw new CheckFailed('Secret de conexão inválido.'); }
  check(['postgres:', 'postgresql:'].includes(url.protocol), 'Protocolo PostgreSQL inválido.');
  check(url.hostname === recoveryHost, 'Hostname diferente do endpoint direto de recuperação; confira a branch e desative pooling.');
  check(['', '5432'].includes(url.port), 'Porta de recuperação inválida.');
  check(url.pathname === '/neondb', 'Nome do banco de recuperação inválido.');
  check(url.username && url.password, 'Credencial de recuperação sem usuário ou senha.');
  check(!url.hash, 'Fragmento inesperado na URL de recuperação.');
  check(process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0', 'Verificação TLS desativada no ambiente.');
  check([...url.searchParams.keys()].every(key => ['sslmode', 'channel_binding'].includes(key)),
    'Parâmetros inesperados na conexão de recuperação.');
  url.searchParams.set('sslmode', 'verify-full');
  url.searchParams.set('options', '-c search_path=public');
  return url;
}

async function verifyIdentity(client, expectedSchema) {
  const stream = client.connection.stream;
  check(stream.encrypted === true && stream.authorized === true, 'TLS do Neon não confirmado.');
  const {rows: [identity]} = await client.query(`
    SELECT current_database() AS database, current_schema() AS schema,
           current_setting('neon.branch_id', true) AS branch
  `);
  check(identity.database === 'neondb' && identity.schema === expectedSchema &&
    (!identity.branch || identity.branch === 'br-wandering-breeze-bbpmc3tg'),
  'Banco ou schema diferente do esperado.');
}

async function fingerprint(client, namespace) {
  const columns = [
    ['id', 'row_to_json(t)::text'],
    ['id', "json_build_array(id, scope, mime, encode(sha256(bytes), 'hex'))::text"],
    ['conversation, seq', 'row_to_json(t)::text'],
    ['version', 'row_to_json(t)::text'],
    ['id', 'row_to_json(t)::text'],
  ];
  const queries = tables.map((table, index) => {
    const [order, data] = columns[index];
    return `(SELECT encode(sha256(convert_to(COALESCE(string_agg(${data}, E'\\n' ORDER BY ${order}), ''), 'UTF8')), 'hex') FROM ${namespace}.${table} t) AS ${table}`;
  });
  const {rows: [hashes]} = await client.query('SELECT ' + queries.join(', '));
  return JSON.stringify(hashes);
}

const canAccess = (group, channel, user) => group.members.includes(user) &&
  (!channel.private || group.owner === user || channel.allowed?.includes(user));

function findImageViewer(state, image) {
  const {social, groups, users} = state;
  const direct = social.conversations[image.scope];
  if (direct) return users.find(user => visible(direct, user.id, social));
  const group = groups.find(entry => entry.id === image.scope);
  if (group && Object.values(group.artwork || {}).some(entry => entry.id === image.id)) {
    return users.find(user => group.members.includes(user.id));
  }
  for (const entry of groups) {
    const channel = entry.channels.find(item => item.id === image.scope);
    if (channel) return users.find(user => canAccess(entry, channel, user.id));
  }
}

async function buildClone(client) {
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
  try {
    const original = await fingerprint(client, source);
    const {rows: [row]} = await client.query('SELECT payload FROM public.voxora_state WHERE id = 1');
    const state = row?.payload;
    check(Array.isArray(state?.users) && state.users.length > 0 && Array.isArray(state.groups) &&
      state.social?.conversations && state.social?.relationships, 'O estado recuperado está ausente ou inválido.');

    const group = state.groups.find(entry => entry.channels.some(channel => channel.messages?.length));
    const channel = group?.channels.find(entry => entry.type === 'text' && entry.messages?.length);
    const groupUser = channel && state.users.find(user => canAccess(group, channel, user.id));
    const relationship = Object.values(state.social.relationships).find(entry => entry.status === 'accepted');
    const friend = relationship && state.users.find(user => user.id === relationship.from);
    const conversation = Object.values(state.social.conversations).find(entry => entry.messages.length &&
      state.users.some(user => visible(entry, user.id, state.social)));
    const participant = conversation && state.users.find(user => visible(conversation, user.id, state.social));
    const {rows: images} = await client.query("SELECT id, scope, mime, encode(sha256(bytes), 'hex') AS hash FROM public.voxora_images ORDER BY id");
    const image = images.find(entry => findImageViewer(state, entry));
    const imageUser = image && findImageViewer(state, image);
    check(groupUser || participant, 'Não há mensagens recuperadas com acesso verificável.');
    check(images.length === 0 || imageUser, 'As imagens recuperadas não têm referência acessível.');

    await client.query(`CREATE SCHEMA ${schema}`);
    for (const table of tables) {
      await client.query(`CREATE TABLE ${schema}.${table} (LIKE public.${table} INCLUDING ALL)`);
      await client.query(`INSERT INTO ${schema}.${table} SELECT * FROM public.${table}`);
    }
    check(await fingerprint(client, schema) === original, 'A cópia de ensaio divergiu do estado recuperado.');

    const sessions = new Map();
    const fixtures = {};
    for (const user of [state.users[0], groupUser, friend, participant, imageUser].filter(Boolean)) {
      if (sessions.has(user.id)) continue;
      const value = token();
      sessions.set(user.id, value);
      fixtures[digest(value)] = {user: user.id, exp: Date.now() + 3 * 60_000, secondFactor: false};
    }
    // Never start the app with recovered sessions enabled. Only this loopback run has these tokens.
    await client.query(`UPDATE ${schema}.voxora_state SET payload = jsonb_set(payload, '{sessions}', $1::jsonb) WHERE id = 1`, [JSON.stringify(fixtures)]);
    await client.query('COMMIT');
    return {original, state, group, channel, groupUser, relationship, friend, conversation, participant, image, imageUser, sessions};
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  }
}

async function boot(connectionString, dataDir) {
  const child = spawn(process.execPath, ['server.js'], {
    cwd: process.cwd(),
    env: {PATH: process.env.PATH, PORT: '0', VOXORA_BIND_HOST: '127.0.0.1', DATA_DIR: dataDir, DATABASE_URL: connectionString},
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const stopped = once(child, 'close').catch(() => {});
  async function stop() {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await stopped;
  }
  try {
    const port = await new Promise((ok, fail) => {
      const abort = () => { clearTimeout(timer); fail(); };
      const timer = setTimeout(abort, 35_000);
      child.once('error', abort);
      child.once('close', abort);
      let output = '';
      child.stdout.on('data', chunk => {
        output = (output + chunk).slice(-256);
        const match = /Voxora disponível na porta (\d+)/.exec(output);
        if (match) {
          clearTimeout(timer);
          child.off('error', abort);
          child.off('close', abort);
          ok(Number(match[1]));
        }
      });
    });
    return {base: `http://127.0.0.1:${port}`, stop};
  } catch {
    await stop();
    throw new CheckFailed('A Voxora não iniciou no schema de ensaio.');
  }
}

function request(base, route, session, data) {
  check(route.startsWith('/api/') || route === '/healthz', 'Rota de teste inválida.');
  const headers = {};
  if (session) headers.Cookie = 'voxora=' + session;
  if (data) headers['Content-Type'] = 'application/json';
  return fetch(base + route, {method: data ? 'POST' : 'GET', headers, redirect: 'error',
    body: data ? JSON.stringify(data) : undefined, signal: AbortSignal.timeout(8_000)});
}

async function payload(response, message) {
  check(response.ok, message);
  return response.json();
}

async function smoke(base, sample) {
  const {state, group, channel, groupUser, relationship, friend, conversation, participant, image, imageUser, sessions} = sample;
  check((await payload(await request(base, '/healthz'), 'A verificação de saúde falhou.')).status === 'ok', 'Estado de saúde inesperado.');
  const anonymous = await request(base, '/api/state');
  check(anonymous.status === 401, 'O estado recuperado aceitou leitura sem sessão.');
  await anonymous.body.cancel();

  const account = state.users[0];
  const dashboard = await payload(await request(base, '/api/state', sessions.get(account.id)), 'Não foi possível consultar uma conta recuperada.');
  check(dashboard.me?.id === account.id && dashboard.me.username === account.username, 'A conta recuperada não corresponde à resposta.');

  if (groupUser) {
    const dashboard = await payload(await request(base, '/api/state', sessions.get(groupUser.id)), 'Não foi possível consultar os servidores recuperados.');
    const restoredChannel = dashboard.groups.find(entry => entry.id === group.id)?.channels.find(entry => entry.id === channel.id);
    check(restoredChannel?.messages.some(message => message.id === channel.messages.at(-1).id && message.text === channel.messages.at(-1).text), 'A mensagem recuperada do servidor não corresponde à resposta.');
  }
  if (friend) {
    const list = await payload(await request(base, '/api/social/relationships', sessions.get(friend.id)), 'Não foi possível consultar as amizades recuperadas.');
    check(list.relationships.some(entry => entry.from === relationship.from && entry.to === relationship.to && entry.status === 'accepted'), 'A amizade recuperada não corresponde à resposta.');
  }
  if (participant) {
    const history = await payload(await request(base, `/api/social/conversations/${encodeURIComponent(conversation.id)}/messages?limit=1`, sessions.get(participant.id)), 'Não foi possível consultar as conversas recuperadas.');
    check(history.messages[0]?.id === conversation.messages.at(-1).id && history.messages[0].text === conversation.messages.at(-1).text, 'A mensagem da conversa recuperada não corresponde à resposta.');
  }
  if (imageUser) {
    const attachment = await request(base, `/api/social/images/${encodeURIComponent(image.id)}`, sessions.get(imageUser.id));
    check(attachment.ok && attachment.headers.get('content-type') === image.mime &&
      digest(Buffer.from(await attachment.arrayBuffer())) === image.hash, 'A imagem recuperada não corresponde à resposta.');
  }
  const verified = ['conta', ...(groupUser ? ['servidor e mensagem'] : []), ...(friend ? ['amizade'] : []),
    ...(participant ? ['mensagem privada'] : []), ...(imageUser ? ['imagem'] : [])];
  console.log('Inicialização e /healthz aprovadas. Leituras autenticadas verificadas:', verified.join(', '));

  const credentials = {username: 'qa_' + randomBytes(7).toString('hex'), password: token()};
  const newAccount = await payload(await request(base, '/api/register', null, credentials), 'Falha ao cadastrar a conta sintética do ensaio.');
  const login = await request(base, '/api/login', null, credentials);
  const cookie = /\bvoxora=([a-f0-9]{64})/.exec(login.headers.get('set-cookie') || '')?.[1];
  const identity = await payload(login, 'Falha no login da conta sintética do ensaio.');
  check(cookie && identity.me?.id === newAccount.me?.id && identity.me.username === credentials.username, 'Sessão sintética inválida.');
  return {credentials, accountId: identity.me.id};
}

async function main() {
  check(project('./package.json').version === '1.6.1', 'O checkout não é Voxora 1.6.1.');
  const base = connection();
  const client = new Client({connectionString: base.href, connectionTimeoutMillis: 8_000,
    statement_timeout: 20_000, enableChannelBinding: true});
  const temp = await mkdtemp(join(tmpdir(), 'voxora-recovery-'));
  let app;
  let sample;
  try {
    await client.connect();
    await verifyIdentity(client, source);
    sample = await buildClone(client);
    // Never include public in search_path, including as a fallback for missing relations.
    base.searchParams.set('options', '-c search_path=' + schema);
    const scoped = new Client({connectionString: base.href, connectionTimeoutMillis: 8_000});
    try { await scoped.connect(); await verifyIdentity(scoped, schema); }
    finally { await scoped.end(); }
    app = await boot(base.href, temp);
    const fixture = await smoke(app.base, sample);
    await app.stop();
    app = await boot(base.href, temp);
    const persisted = await payload(await request(app.base, '/api/login', null, fixture.credentials), 'Falha no login após reiniciar a aplicação.');
    check(persisted.me?.id === fixture.accountId, 'Conta sintética não persistiu após reinicialização.');
    console.log('Cadastro, login e persistência após reinicialização aprovados no schema de ensaio.');
  } finally {
    if (app) await app.stop();
    try {
      if (sample) {
        check(await fingerprint(client, source) === sample.original, 'As tabelas originais mudaram entre as leituras do ensaio.');
        console.log('Hashes originais do schema recuperado permaneceram idênticos.');
        console.log('O schema de ensaio foi preservado sem executar exclusão de dados:', schema);
      }
    } finally {
      await client.end().catch(() => {});
      await rmdir(temp).catch(() => {});
    }
  }
}

main().catch(error => {
  const code = typeof error?.code === 'string' && /^[A-Z0-9_]{3,24}$/.test(error.code) ? error.code : null;
  console.error(error instanceof CheckFailed ? error.message : `O ensaio de recuperação falhou${code ? ` (${code})` : ''}.`);
  process.exitCode = 1;
});
