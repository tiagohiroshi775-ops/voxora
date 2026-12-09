'use strict';

const MiB = 1024 * 1024;

function byteLimit(value, fallback) {
  if (value === undefined) return fallback * MiB;
  const limit = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(limit) || limit <= 0) {
    throw new Error('Quota de imagens inválida.');
  }
  return limit;
}

module.exports = function createQuotas(fail) {
  const userLimit = byteLimit(process.env.VOXORA_USER_IMAGE_BYTES, 50);
  const groupLimit = byteLimit(process.env.VOXORA_GROUP_IMAGE_BYTES, 250);
  const users = new Map();
  const groups = new Map();

  function add(map, key, bytes) {
    if (!key || !bytes) return;
    const total = (map.get(key) || 0) + bytes;
    if (total) map.set(key, total);
    else map.delete(key);
  }

  function change(user, group, bytes) {
    add(users, user, bytes);
    add(groups, group, bytes);
  }

  function avatar(user) {
    return user.avatarData ? Buffer.byteLength(user.avatarData, 'base64') : 0;
  }

  function reserve(user, group, bytes, eviction) {
    const released = eviction?.attachment?.size || 0;
    if (bytes > (eviction?.user === user ? released : 0) &&
        (users.get(user) || 0) + bytes - (eviction?.user === user ? released : 0) > userLimit) {
      fail(413, 'Quota de imagens do usuário atingida.');
    }
    if (group && bytes > released && (groups.get(group) || 0) + bytes - released > groupLimit) {
      fail(413, 'Quota de imagens do grupo atingida.');
    }
    if (released) change(eviction.user, group, -released);
    change(user, group, bytes);
  }

  function avatarChange(user, next) {
    const delta = next - avatar(user);
    if (delta > 0 && (users.get(user.id) || 0) + delta > userLimit) {
      fail(413, 'Quota de imagens do usuário atingida.');
    }
    change(user.id, null, delta);
  }

  function rebuild(db) {
    users.clear();
    groups.clear();
    for (const user of db.users) change(user.id, null, avatar(user));
    for (const group of db.groups) {
      for (const image of Object.values(group.artwork || {})) change(image.uploader, group.id, image.size);
      for (const channel of group.channels) {
        for (const message of channel.messages) change(message.user, group.id, message.attachment?.size);
      }
    }
    for (const conversation of Object.values(db.social.conversations)) {
      const group = conversation.kind === 'group' ? conversation.id : null;
      for (const image of Object.values(conversation.artwork || {})) change(image.uploader, group, image.size);
      for (const message of conversation.messages) change(message.user, group, message.attachment?.size);
    }
  }

  return {rebuild, reserve, avatarChange, change, forgetUser: id => users.delete(id)};
};
