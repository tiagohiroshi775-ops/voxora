'use strict';

const maxBufferedBytes = 1024 * 1024;
const stallTimeout = 30_000;
const broadcastInterval = 20;

module.exports = function createRealtime({online, live, onLeave, render, context}) {
  let pending = false;

  function detach(client) {
    if (online.get(client.id) !== client) return false;
    online.delete(client.id);
    client.pendingState = null;
    return true;
  }

  function remove(client) {
    if (detach(client)) {
      onLeave(client);
      broadcast();
    }
  }

  function disconnect(client) {
    remove(client);
    client.res.destroy();
  }

  function writable(client) {
    const {res} = client;
    return !res.destroyed && !res.writableEnded && live(client);
  }

  function flushState(client) {
    if (!writable(client)) return disconnect(client);
    if (!client.pendingState || client.res.writableNeedDrain) return;
    const data = client.pendingState;
    client.pendingState = null;
    write(client, data);
  }

  function write(client, frame) {
    const {res} = client;
    if (!writable(client)) return disconnect(client);
    if (res.writableNeedDrain && res.writableLength + Buffer.byteLength(frame) > maxBufferedBytes) {
      return disconnect(client);
    }
    if (!res.write(frame) && !client.blockedAt) {
      client.blockedAt = Date.now();
      res.once('drain', () => {
        client.blockedAt = null;
        flushState(client);
      });
    }
  }

  const frame = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  function emit(client, event, data) {
    write(client, frame(event, data));
  }

  function broadcast() {
    if (pending || !online.size) return;
    pending = true;
    setTimeout(() => {
      pending = false;
      if (!online.size) return;
      const shared = context();
      const frames = new Map();
      for (const client of [...online.values()]) {
        if (!writable(client)) {
          disconnect(client);
          continue;
        }
        if (!frames.has(client.uid)) frames.set(client.uid, frame('state', render(client.uid, shared)));
        client.pendingState = frames.get(client.uid);
        flushState(client);
      }
    }, broadcastInterval).unref();
  }

  setInterval(() => {
    const now = Date.now();
    for (const client of [...online.values()]) {
      if (!writable(client) || (client.blockedAt && now - client.blockedAt >= stallTimeout)) disconnect(client);
      else if (!client.blockedAt) write(client, ': ping\n\n');
    }
  }, 15_000).unref();

  return {broadcast, detach, emit, remove};
};
