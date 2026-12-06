'use strict';

const {randomUUID} = require('node:crypto');
const {readImage} = require('./images');
const {pair, blockKey, blocked, friends, visible, artworkView, removeMember} = require('./state');

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const resource = /^\/api\/social\/conversations\/([^/]+)(?:\/(messages|read|leave|image|owner))?$/;

module.exports = function createSocialApi(deps) {
  const {db, user, fail, json, body, limit, save, notify, isOnline, findRoom, getImage, authorize, committed, quotas, page} = deps;

  function userResult(state, viewer, target) {
    return {id: target.id, username: target.username, name: target.name,
      online: deps.canSeePresence(viewer,target.id,state) && isOnline(target.id),
      ...(target.avatar && friends(state, viewer, target.id) && {avatar: '/api/avatar/' + target.id + '?v=' + target.avatar})};
  }

  function conversationFor(state, cid, uid) {
    const conversation = uuid.test(cid) && state.conversations[cid];
    if (!conversation || !visible(conversation, uid, state)) fail(404, 'Conversa não encontrada.');
    return conversation;
  }

  function canSend(state, conversation, uid) {
    const others = Object.keys(conversation.members).filter(member => member !== uid);
    if (!others.length || others.some(other => !user(other) || blocked(state, uid, other)) ||
        (conversation.kind === 'direct' && !friends(state, uid, others[0]))) {
      fail(403, 'Envio indisponível para esta conversa.');
    }
  }

  function number(value, min, max, fallback) {
    if (value == null) return fallback;
    if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value)) ||
        Number(value) < min || Number(value) > max) fail(400, 'Parâmetro numérico inválido.');
    return Number(value);
  }

  function conversationView(conversation, uid) {
    const cursor = conversation.members[uid];
    return {
      id: conversation.id,
      kind: conversation.kind,
      title: conversation.title,
      artwork: artworkView(conversation.artwork),
      owner: conversation.kind === 'group' ? conversation.owner : undefined,
      ownerVote: conversation.ownerVotes?.[uid],
      participants: Object.keys(conversation.members),
      profiles: Object.keys(conversation.members).map(user).filter(Boolean)
        .map(target => userResult(db().social, uid, target)),
      lastRead: cursor,
      unread: conversation.messages.reduce((count, message) =>
        count + Number(message.seq > cursor && message.user !== uid), 0),
      lastMessage: conversation.messages.at(-1) || null,
    };
  }

  function relation(state, uid, b) {
    const target = b.user;
    if (typeof target !== 'string' || !uuid.test(target) || target === uid || !user(target)) fail(404, 'Usuário não encontrado.');
    const key = pair(uid, target);
    const current = state.relationships[key];
    const ownBlock = blockKey(uid, target);
    switch (b.action) {
      case 'block':
        state.blocks[ownBlock] = true;
        delete state.relationships[key];
        break;
      case 'unblock':
        delete state.blocks[ownBlock];
        break;
      case 'request':
        if (blocked(state, uid, target)) fail(404, 'Usuário não encontrado.');
        if (current) fail(409, 'Já existe um vínculo ou uma solicitação.');
        limit('social-request:' + uid + ':' + target, 1, 5 * 60_000);
        if (Object.values(state.relationships).filter(entry =>
          entry.from === uid && entry.status === 'pending').length >= 50) {
          fail(429, 'Limite de solicitações pendentes atingido.');
        }
        state.relationships[key] = {from: uid, to: target, status: 'pending'};
        break;
      case 'accept':
      case 'decline':
        if (!current || current.to !== uid || current.status !== 'pending') {
          fail(404, 'Solicitação não encontrada.');
        }
        if (b.action === 'accept') current.status = 'accepted';
        else delete state.relationships[key];
        break;
      case 'remove':
        if (!current || current.status !== 'accepted') fail(404, 'Amizade não encontrada.');
        delete state.relationships[key];
        break;
      case 'cancel':
        if (!current || current.from !== uid || current.status !== 'pending') {
          fail(404, 'Solicitação não encontrada.');
        }
        delete state.relationships[key];
        break;
      default:
        fail(400, 'Ação inválida.');
    }
    return target;
  }

  function createConversation(state, uid, b) {
    const targets = b.participants;
    const group = b.kind === 'group';
    if (!group && b.kind !== 'direct') fail(400, 'Tipo de conversa inválido.');
    if (!Array.isArray(targets) || targets.length < (group ? 2 : 1) ||
        targets.length > (group ? 19 : 1) || new Set(targets).size !== targets.length ||
        targets.some(id => typeof id !== 'string' || !uuid.test(id) || id === uid)) {
      fail(400, 'Participantes inválidos.');
    }
    const ids = [uid, ...targets];
    if (targets.some(target => !user(target) || !friends(state, uid, target)) ||
        ids.some(a => ids.some(b => blocked(state, a, b)))) {
      fail(403, 'Participantes indisponíveis.');
    }
    const directUsers = group ? null : ids.sort();
    if (directUsers) {
      const existing = Object.values(state.conversations).find(conversation =>
        conversation.kind === 'direct' && conversation.directUsers.join(':') === directUsers.join(':'));
      if (existing) return existing;
    }
    const title = typeof b.title === 'string' ? b.title.trim() : '';
    if (group && (title.length < 2 || title.length > 60)) fail(400, 'Título inválido.');
    const id = randomUUID();
    const conversation = {id, kind: b.kind, title: group ? title : null, directUsers,
      members: Object.fromEntries(ids.map(participant => [participant, 0])), messages: [],
      ...(group && {owner: uid})};
    state.conversations[id] = conversation;
    return conversation;
  }

  function attachment(scope, image) {
    const id = randomUUID();
    return {
      blob: {...image, id, scope},
      ref: {id, mime: image.mime, size: image.bytes.length, url: '/api/social/images/' + id},
    };
  }

  async function sendMessage(state, conversation, sender, text, uploaded) {
    const message = {id: randomUUID(), seq: conversation.messages.length + 1, user: sender.id,
      name: sender.name, text, time: Date.now()};
    const file = uploaded && attachment(conversation.id, uploaded);
    if (file) {
      quotas.reserve(sender.id, conversation.kind === 'group' ? conversation.id : null, file.ref.size);
      message.attachment = file.ref;
    }
    conversation.messages.push(message);
    await save({image:file?.blob, message:{conversation:conversation.id, value:message}});
    const recipients = Object.keys(conversation.members).filter(uid => visible(conversation, uid, state));
    notify(recipients, 'social-message', {conversation: conversation.id, message});
    notify(recipients.filter(uid => uid !== sender.id && !blocked(state, uid, sender.id) &&
      conversation.members[uid] < message.seq),
    'social-notification', {conversation: conversation.id, seq: message.seq, id: message.id});
    return message;
  }

  function serveImage(res, image) {
    if (!image) fail(404, 'Imagem não encontrada.');
    res.writeHead(200, {'Content-Type': image.mime, 'Content-Length': image.bytes.length,
      'Content-Disposition': 'inline', 'Cache-Control': 'private, no-store'});
    res.end(image.bytes);
  }

  function artworkTarget(state, type, id, uid) {
    if (type === 'conversation') {
      const conversation = conversationFor(state, id, uid);
      if (conversation.kind !== 'group') fail(404, 'Grupo privado não encontrado.');
      const members = Object.keys(conversation.members);
      return {target: conversation, owner: conversation.owner, members};
    }
    const group = db().groups.find(entry => entry.id === id && entry.members.includes(uid));
    if (!group) fail(404, 'Servidor não encontrado.');
    return {target: group, owner: group.owner, members: group.members};
  }

  async function updateArtwork(req, res, url, state, uid, type, id, slot) {
    const check = () => {
      const access = artworkTarget(state, type, id, uid);
      if (access.owner !== uid) fail(403, 'Apenas o proprietário pode alterar a imagem.');
      return access;
    };
    check();
    const remove = url.searchParams.get('remove') === '1';
    limit('social-artwork:' + uid, 8, 60_000);
    if (remove) await body(req);
    const image = remove ? null : await readImage(req, fail);
    await committed();
    authorize(req);
    const {target, members} = check();
    const old = target.artwork?.[slot];
    const artwork = {...target.artwork};
    const file = image && attachment(id, image);
    if (file) {
      quotas.reserve(uid, id, file.ref.size, old && {user:old.uploader, attachment:old});
      artwork[slot] = {...file.ref, uploader:uid};
    } else if (old) {
      quotas.change(old.uploader, id, -old.size);
      delete artwork[slot];
    }
    target.artwork = artwork;
    await save({image:file?.blob, deleteImages:old ? [old.id] : []});
    notify(members, 'social-refresh', {});
    if (type === 'server') deps.refreshLegacy();
    return json(res, 200, {artwork:artworkView(artwork)});
  }

  async function route(req, res, url, session) {
    const uid = session.user.id;
    const state = db().social;
    const path = url.pathname;
    const method = req.method;
    limit('social-api:' + uid, 240, 60_000);
    if (method !== 'GET' && method !== 'POST') fail(405, 'Método inválido.');

    if (method === 'GET' && path === '/api/social/users') {
      limit('social-search:' + uid, 40, 60_000);
      const query = (url.searchParams.get('q') || '').trim().toLowerCase();
      if (!/^[a-z0-9][a-z0-9_.-]{1,23}$/.test(query)) fail(400, 'Pesquisa inválida.');
      const users = db().users.filter(target => target.id !== uid && target.username.startsWith(query) &&
        !blocked(state, uid, target.id)).sort((a, b) => a.username.localeCompare(b.username)).slice(0, 20);
      return json(res, 200, {users: users.map(target => userResult(state, uid, target))});
    }
    if (path === '/api/social/relationships') {
      if (method === 'GET') {
        const relationships = Object.values(state.relationships).filter(entry =>
          entry.from === uid || entry.to === uid).map(entry => ({
          ...entry, user: userResult(state, uid, user(entry.from === uid ? entry.to : entry.from)),
        }));
        const blocks = Object.keys(state.blocks).filter(key => key.startsWith(uid + ':'))
          .map(key => key.split(':')[1]);
        return json(res, 200, {relationships, blocks});
      }
      limit('social-relationships:' + uid, 20, 60_000);
      const input = await body(req);
      await committed();
      authorize(req);
      const target = relation(state, uid, input);
      await save();
      notify([uid, target], 'social-refresh', {});
      deps.refreshLegacy();
      return json(res, 200, {ok: true});
    }
    if (path === '/api/social/presence') {
      if (method === 'GET') return json(res, 200, {visibility: state.privacy[uid] || 'servers'});
      const input = await body(req);
      await committed();
      authorize(req);
      if (!['hidden', 'friends', 'servers', 'everyone'].includes(input.visibility)) fail(400, 'Visibilidade inválida.');
      const previous = {...state, privacy: {...state.privacy}};
      state.privacy[uid] = input.visibility;
      await save();
      deps.presenceChanged(uid, previous);
      return json(res, 200, {visibility: state.privacy[uid]});
    }
    if (path === '/api/social/conversations') {
      if (method === 'GET') {
        const conversations = Object.values(state.conversations).filter(entry => visible(entry, uid, state));
        conversations.sort((a, b) => (b.messages.at(-1)?.time || 0) - (a.messages.at(-1)?.time || 0));
        return json(res, 200, {conversations: conversations.map(entry => conversationView(entry, uid))});
      }
      limit('social-create:' + uid, 10, 60_000);
      const input = await body(req);
      await committed();
      authorize(req);
      const conversation = createConversation(state, uid, input);
      await save();
      notify(Object.keys(conversation.members), 'social-refresh', {});
      return json(res, 200, {conversation: conversationView(conversation, uid)});
    }
    if (method === 'GET' && path === '/api/social/notifications') {
      const notifications = [];
      for (const entry of Object.values(state.conversations)) {
        if (!visible(entry, uid, state)) continue;
        const cursor = entry.members[uid];
        let count = 0;
        for (let i = entry.messages.length - 1; i >= cursor && count < 50; i--) {
          const message = entry.messages[i];
          if (message.user === uid || (message.user && blocked(state, uid, message.user))) continue;
          notifications.push({conversation: entry.id, seq: message.seq, id: message.id, time: message.time});
          count++;
        }
      }
      notifications.sort((a, b) => b.time - a.time);
      return json(res, 200, {notifications: notifications.slice(0, 50)});
    }

    const artworkRoute = path.match(/^\/api\/social\/artwork\/(server|conversation)\/([^/]+)\/(icon|banner)$/);
    if (method === 'POST' && artworkRoute && uuid.test(artworkRoute[2])) {
      return updateArtwork(req, res, url, state, uid, ...artworkRoute.slice(1));
    }

    const imageId = path.match(/^\/api\/social\/images\/([^/]+)$/)?.[1];
    if (method === 'GET' && imageId && uuid.test(imageId)) {
      // The scope comes from the persisted blob, never from caller-supplied input.
      const scope = await getImage(imageId);
      await committed();
      authorize(req);
      if (!scope) fail(404, 'Imagem não encontrada.');
      const checkScope = () => {
        if (Object.hasOwn(state.conversations, scope)) conversationFor(state, scope, uid);
        else if (db().groups.some(group => group.id === scope)) {
          const {target} = artworkTarget(state, 'server', scope, uid);
          if (!Object.values(target.artwork || {}).some(image => image.id === imageId)) fail(404, 'Imagem não encontrada.');
        } else {
          const group = db().groups.find(entry => entry.channels.some(channel => channel.id === scope));
          if (!group) fail(404, 'Imagem não encontrada.');
          try { findRoom(group.id, scope, uid); }
          catch (error) {
            if (error.status === 403 || error.status === 404) fail(404, 'Imagem não encontrada.');
            throw error;
          }
        }
      };
      checkScope();
      const image = await getImage(imageId, scope);
      await committed();
      authorize(req);
      checkScope();
      return serveImage(res, image);
    }
    if (method === 'POST' && path === '/api/social/channel-image') {
      const group = url.searchParams.get('group');
      const channel = url.searchParams.get('channel');
      const room = findRoom(group, channel, uid);
      if (room.c.type !== 'text') fail(400, 'Canal inválido.');
      limit('social-image:' + uid, 8, 60_000);
      const image = await readImage(req, fail);
      await committed();
      authorize(req);
      const {g, c} = findRoom(group, channel, uid);
      const file = attachment(c.id, image);
      const message = {id: randomUUID(), user: uid, name: session.user.name, text: '',
        time: Date.now(), attachment: file.ref};
      const eviction = c.messages.length >= 500 ? c.messages[0] : null;
      quotas.reserve(uid, g.id, file.ref.size, eviction);
      if (eviction) c.messages.shift();
      c.messages.push(message);
      await save({image:file.blob, deleteImages:eviction?.attachment ? [eviction.attachment.id] : []});
      deps.channelNotice(g, c, message);
      return json(res, 200, {message});
    }

    const match = path.match(resource);
    if (!match) fail(404, 'Rota não encontrada.');
    const [, cid, action] = match;
    const conversation = conversationFor(state, cid, uid);
    if (method === 'GET' && !action) return json(res, 200, {conversation: conversationView(conversation, uid)});
    if (method === 'GET' && action === 'messages') {
      const before = number(url.searchParams.get('before'), 1, Number.MAX_SAFE_INTEGER,
        conversation.messages.length + 1);
      const size = number(url.searchParams.get('limit'), 1, 100, 50);
      const pending = page(conversation.id, before, size);
      if (pending) {
        const result = await pending;
        await committed();
        authorize(req);
        conversationFor(state, cid, uid);
        return json(res, 200, result);
      }
      const end = Math.min(before - 1, conversation.messages.length);
      const start = Math.max(end - size, 0);
      return json(res, 200, {messages: conversation.messages.slice(start, end).reverse(),
        nextBefore: start ? start + 1 : null});
    }
    if (method !== 'POST') fail(405, 'Método inválido.');
    if (action === 'messages' || action === 'image') {
      canSend(state, conversation, uid);
      limit('social-message:' + uid, 30, 10_000);
      let text = '';
      let image;
      if (action === 'image') {
        limit('social-image:' + uid, 8, 60_000);
        image = await readImage(req, fail);
      } else {
        const input = await body(req);
        text = typeof input.text === 'string' ? input.text.trim() : '';
        if (!text || text.length > 2000) fail(400, 'Mensagem inválida.');
      }
      await committed();
      authorize(req);
      conversationFor(state, cid, uid);
      canSend(state, conversation, uid);
      return json(res, 200, {message: await sendMessage(state, conversation, session.user, text, image)});
    }
    if (action === 'read') {
      const input = await body(req);
      await committed();
      authorize(req);
      conversationFor(state, cid, uid);
      const through = number(input.through, 1, conversation.messages.length);
      if (!through) fail(400, 'Informe a última mensagem lida.');
      conversation.members[uid] = Math.max(through, conversation.members[uid]);
      await save();
      notify([uid], 'social-refresh', {});
      return json(res, 200, {lastRead: conversation.members[uid]});
    }
    if (action === 'owner' && conversation.kind === 'group') {
      limit('social-owner:' + uid, 10, 60_000);
      const {user: successor} = await body(req);
      await committed();
      authorize(req);
      conversationFor(state, cid, uid);
      if (conversation.owner && conversation.owner !== uid) fail(403, 'Apenas o proprietário pode transferir a responsabilidade.');
      if (typeof successor !== 'string' || !uuid.test(successor) ||
          !Object.hasOwn(conversation.members, successor) || !user(successor) ||
          (conversation.owner && successor === uid)) fail(400, 'Selecione um integrante ativo.');
      if (conversation.owner) {
        conversation.owner = successor;
      } else {
        // Legacy groups have no provenance for their creator. Require every active member's consent.
        conversation.ownerVotes ??= {};
        conversation.ownerVotes[uid] = successor;
        if (Object.keys(conversation.members).every(member => conversation.ownerVotes[member] === successor)) {
          conversation.owner = successor;
        }
      }
      if (conversation.owner) delete conversation.ownerVotes;
      await save();
      notify(Object.keys(conversation.members), 'social-refresh', {});
      return json(res, 200, {conversation: conversationView(conversation, uid)});
    }
    if (action === 'leave' && conversation.kind === 'group') {
      await committed();
      authorize(req);
      conversationFor(state, cid, uid);
      if (conversation.owner === uid && Object.keys(conversation.members).length > 1) {
        fail(409, 'Transfira a propriedade antes de sair.');
      }
      removeMember(conversation, uid);
      await save();
      notify([uid, ...Object.keys(conversation.members)], 'social-refresh', {});
      return json(res, 200, {ok: true});
    }
    fail(405, 'Método inválido.');
  }

  return route;
};
