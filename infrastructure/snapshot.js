'use strict';

const {artworkView} = require('../social/state');

function prepare(users, online, live, userView) {
  const connected = new Set();
  const rooms = new Map();
  for (const client of online.values()) {
    if (!live(client)) continue;
    connected.add(client.uid);
    if (!client.room) continue;
    if (!rooms.has(client.room)) rooms.set(client.room, []);
    rooms.get(client.room).push({user:client.uid, ...userView(users.get(client.uid)),
      id:client.id, muted:client.muted, screen:client.screen, camera:!!client.camera});
  }
  return {users, connected, rooms};
}

function render(db, uid, {users, connected, rooms}, {ownView, userView, accessible, canSeePresence}) {
  return {
    me: ownView(users.get(uid)),
    groups: db.groups.filter(group => group.members.includes(uid)).map(group => ({
      id: group.id, name: group.name, owner: group.owner, code: group.code, artwork: artworkView(group.artwork),
      members: group.members.map(id => ({...userView(users.get(id)),
        online: connected.has(id) && canSeePresence(uid, id, db.social, true)})),
      channels: group.channels.filter(channel => accessible(channel, uid, group)).map(channel => ({
        id: channel.id, name: channel.name, type: channel.type, private: channel.private,
        code: channel.owner === uid || group.owner === uid ? channel.code : undefined,
        owner: channel.owner,
        messages: channel.type === 'text' ? channel.messages.slice(-150) : undefined,
        participants: rooms.get(channel.id) || [],
      })),
    })),
  };
}

module.exports = {prepare, render};
