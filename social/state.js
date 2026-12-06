'use strict';

function migrate(db) {
  db.social ??= {relationships: {}, blocks: {}, privacy: {}, conversations: {}};
  for (const group of Object.values(db.social.conversations)) {
    if (group.kind === 'group' && !Object.hasOwn(group.members, group.owner)) {
      group.owner = null;
    }
  }
}

const pair = (a, b) => [a, b].sort().join(':');
const blockKey = (a, b) => a + ':' + b;

function blocked(state, a, b) {
  return Boolean(state.blocks[blockKey(a, b)] || state.blocks[blockKey(b, a)]);
}

function friends(state, a, b) {
  return state.relationships[pair(a, b)]?.status === 'accepted';
}

function canSeePresence(state, viewer, subject, sharedServer = false) {
  if (viewer === subject) return true;
  if (blocked(state, viewer, subject)) return false;
  const visibility = state.privacy[subject] || 'servers';
  return visibility === 'everyone' ||
    (visibility === 'servers' && sharedServer) ||
    (visibility !== 'hidden' && friends(state, viewer, subject));
}

function visible(conversation, uid, state) {
  return Object.hasOwn(conversation.members, uid) &&
    (conversation.kind === 'group' || !blocked(state, ...conversation.directUsers));
}

function artworkView(artwork) {
  if (!artwork) return undefined;
  return Object.fromEntries(Object.entries(artwork)
    .map(([slot, {uploader, ...reference}]) => [slot, reference]));
}

function removeUser(state, uid) {
  for (const [key, relation] of Object.entries(state.relationships)) {
    if (relation.from === uid || relation.to === uid) delete state.relationships[key];
  }
  for (const key of Object.keys(state.blocks)) {
    if (key.split(':').includes(uid)) delete state.blocks[key];
  }
  delete state.privacy[uid];
  for (const conversation of Object.values(state.conversations)) {
    if (Object.hasOwn(conversation.members, uid)) removeMember(conversation, uid);
    for (const message of conversation.messages) {
      if (message.user === uid) {
        message.user = null;
        message.name = 'Conta excluída';
      }
    }
  }
}

function removeMember(conversation, uid) {
  delete conversation.members[uid];
  if (conversation.owner === uid) conversation.owner = null;
  delete conversation.ownerVotes;
}

module.exports = {migrate, pair, blockKey, blocked, friends, canSeePresence, visible, artworkView, removeMember, removeUser};
