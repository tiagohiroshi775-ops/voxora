'use strict';

const {createHmac} = require('node:crypto');

module.exports = function iceServers() {
  const servers = [
    {urls:'stun:stun.l.google.com:19302'},
    {urls:'stun:stun1.l.google.com:19302'},
  ];
  const {TURN_URL:urls, TURN_SHARED_SECRET:secret, TURN_USERNAME:legacyUser, TURN_CREDENTIAL:legacyPass} = process.env;
  if (!urls) return servers;
  if (secret) {
    const username = String(Math.floor(Date.now() / 1000) + 3600);
    const credential = createHmac('sha1', secret).update(username).digest('base64');
    servers.push({urls, username, credential});
  } else if (legacyUser && legacyPass) {
    servers.push({urls, username:legacyUser, credential:legacyPass});
  }
  return servers;
};
