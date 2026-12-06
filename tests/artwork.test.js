'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const createApi = require('../social/api');
const {randomUUID} = require('node:crypto');

test('artwork checks membership and ownership and removes image references', async () => {
  const owner = randomUUID();
  const member = randomUUID();
  const stranger = randomUUID();
  const server = {id: randomUUID(), owner, members: [owner, member], channels: []};
  const db = {groups: [server], social: {conversations: {}}};
  const images = new Map();
  const route = createApi({
    db: () => db,
    fail(status, message) { throw Object.assign(Error(message), {status}); },
    body: async () => ({}),
    limit() {},
    async save({image, deleteImages}) {
      if (image) images.set(image.id, image);
      for (const id of deleteImages) images.delete(id);
    },
    quotas: {change() {}},
    notify() {},
    authorize() {},
    committed: async () => {},
    refreshLegacy() {},
    async getImage(id, scope) {
      const image = images.get(id);
      return scope ? (image?.scope === scope ? image : undefined) : image?.scope;
    },
    json(res, status, result) { res.payload = result; },
  });
  const path = '/api/social/artwork/server/' + server.id + '/icon';
  const call = async (uid, url, method = 'GET', req = {}) => {
    const res = {
      writeHead(status) { this.status = status; },
      end(bytes) { this.bytes = bytes; },
    };
    await route({method, ...req}, res, new URL(url, 'http://localhost'), {user: {id: uid}});
    return res;
  };
  await assert.rejects(call(stranger, path + '?remove=1', 'POST'), {status: 404});
  await assert.rejects(call(member, path + '?remove=1', 'POST'), {status: 403});
  const existing = {id: randomUUID(), scope: server.id, mime: 'image/png', bytes: Buffer.from('fixture')};
  server.artwork = {icon: {id: existing.id}};
  images.set(existing.id, existing);
  const download = '/api/social/images/' + existing.id;
  await assert.rejects(call(stranger, download), {status: 404});
  assert.equal((await call(member, download)).status, 200);
  assert.deepEqual((await call(owner, path + '?remove=1', 'POST')).payload, {artwork: {}});
  assert.equal(images.has(existing.id), false);
  await assert.rejects(call(member, download), {status: 404});
});
