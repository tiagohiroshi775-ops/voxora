'use strict';

module.exports = function createTraffic(fail) {
  const attempts = new Map();
  let requests = 0;
  let hashes = 0;

  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [key, value] of attempts) if (value.until <= now) attempts.delete(key);
  }, 30_000);
  sweep.unref();

  function limit(key, max, window) {
    const now = Date.now();
    let entry = attempts.get(key);
    if (!entry || entry.until <= now) {
      if (!entry && attempts.size >= 50_000) fail(503, 'Servidor ocupado.');
      entry = {count: 0, until: now + window};
      attempts.set(key, entry);
    }
    if (++entry.count > max) {
      const error = new Error('Muitas tentativas. Tente novamente em instantes.');
      error.status = 429;
      error.retryAfter = Math.ceil((entry.until - now) / 1000);
      throw error;
    }
  }

  function admit(res) {
    if (requests >= 128) fail(503, 'Servidor ocupado.');
    requests++;
    function release() {
      res.off('finish', release);
      res.off('close', release);
      requests--;
    }
    res.once('finish', release);
    res.once('close', release);
  }

  async function hash(scrypt, ...args) {
    if (hashes >= 4) fail(503, 'Autenticação ocupada.');
    hashes++;
    try { return await scrypt(...args); }
    finally { hashes--; }
  }

  async function body(req) {
    const max = 200_000;
    if (Number(req.headers['content-length']) > max) fail(413, 'Requisição muito grande.');
    const chunks = [];
    let length = 0;
    for await (const chunk of req.iterator({destroyOnReturn: false})) {
      length += chunk.length;
      if (length > max) fail(413, 'Requisição muito grande.');
      chunks.push(chunk);
    }
    let value;
    try { value = length ? JSON.parse(Buffer.concat(chunks, length).toString('utf8')) : {}; }
    catch { fail(400, 'JSON inválido.'); }
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail(400, 'JSON inválido.');
    return value;
  }

  return {limit, admit, hash, body};
};
