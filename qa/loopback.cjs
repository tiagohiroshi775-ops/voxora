'use strict';

const {Server} = require('node:net');
const listen = Server.prototype.listen;

// Also isolates the unmodified baseline, which binds to all interfaces by default.
Server.prototype.listen = function (port, host, ...args) {
  if (!Number.isInteger(port) || !['127.0.0.1', '0.0.0.0'].includes(host)) {
    throw new Error('QA somente em porta TCP loopback.');
  }
  return listen.call(this, port, '127.0.0.1', ...args);
};
