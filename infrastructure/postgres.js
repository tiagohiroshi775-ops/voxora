'use strict';

const {readFile} = require('node:fs/promises');
const {join} = require('node:path');
const {Client, Pool} = require('pg');

async function transaction(pool, action) {
  const client = await pool.connect();
  let discard;
  try {
    await client.query('BEGIN');
    const result = await action(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try { await client.query('ROLLBACK'); }
    catch (rollbackError) { discard = rollbackError; }
    throw error;
  } finally {
    client.release(discard);
  }
}

async function connect(connectionString, onBroken) {
  const config = {connectionString, connectionTimeoutMillis: 5000, statement_timeout: 8000,
    idle_in_transaction_session_timeout: 10000, keepAlive: true};
  const lock = new Client(config);
  lock.on('error', onBroken);
  lock.on('end', onBroken);
  await lock.connect();
  // Legacy state and live signaling are process-local. Fence a second primary.
  const {rows} = await lock.query('SELECT pg_try_advisory_lock(551388, hashtext(current_schema())) AS acquired');
  if (!rows[0].acquired) {
    await lock.end();
    throw new Error('Já existe um processo ativo para este banco Voxora.');
  }
  const pulse = setInterval(() => {
    lock.query({text:'SELECT 1', query_timeout:5000}).catch(onBroken);
  }, 10_000);
  pulse.unref();

  const pool = new Pool({...config, max: 3});
  pool.on('error', () => console.error('Uma conexão ociosa com PostgreSQL foi descartada.'));
  return pool;
}

async function migrate(pool) {
  const sql = await readFile(join(__dirname, '../migrations/002-infrastructure.sql'), 'utf8');
  await transaction(pool, async client => {
    await client.query(sql);
    const marker = await client.query(
      'INSERT INTO voxora_infrastructure_migrations VALUES (2) ON CONFLICT DO NOTHING RETURNING version');
    if (!marker.rowCount) return;
    await client.query(`
      INSERT INTO voxora_social_messages (conversation, seq, message)
      SELECT conversation.key::uuid, (message.value->>'seq')::bigint, message.value
      FROM voxora_state
      CROSS JOIN LATERAL jsonb_each(COALESCE(payload#>'{social,conversations}', '{}'::jsonb)) AS conversation
      CROSS JOIN LATERAL jsonb_array_elements(conversation.value->'messages') AS message
      WHERE id = 1
    `);
  });
}

async function persist(pool, update, changes) {
  const {image, message, deleteImages, anonymize} = changes;
  if (!image && !message && !deleteImages?.length && !anonymize) return update(pool);
  return transaction(pool, async client => {
    const next = await update(client);
    if (image) await client.query('INSERT INTO voxora_images (id,scope,mime,bytes) VALUES ($1,$2,$3,$4)',
      [image.id, image.scope, image.mime, image.bytes]);
    if (message) await client.query('INSERT INTO voxora_social_messages VALUES ($1,$2,$3::jsonb)',
      [message.conversation, message.value.seq, message.value]);
    if (deleteImages?.length) await client.query('DELETE FROM voxora_images WHERE id = ANY($1::uuid[])', [deleteImages]);
    if (anonymize) await client.query(`
      UPDATE voxora_social_messages
      SET message = message || '{"user":null,"name":"Conta excluída"}'::jsonb
      WHERE message->>'user' = $1`, [anonymize]);
    return next;
  });
}

async function page(pool, conversation, before, limit) {
  const result = await pool.query(`
    SELECT message FROM voxora_social_messages
    WHERE conversation = $1 AND seq < $2 ORDER BY seq DESC LIMIT $3`,
  [conversation, before, limit + 1]);
  const messages = result.rows.slice(0, limit).map(row => row.message);
  return {messages, nextBefore: result.rows.length > limit ? messages.at(-1).seq : null};
}

module.exports = {connect, migrate, persist, page};
