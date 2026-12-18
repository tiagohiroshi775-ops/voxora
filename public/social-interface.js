'use strict';

const socialInterface = (() => {
  const formats = new Map([
    ['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/webp', 'webp'], ['image/gif', 'gif'],
  ]);
  const messages = new Map();
  const drafts = new Map();
  let relationships = [], blocks = [], conversations = [];
  let current, filter = 'all', timer, revision = 0;
  let loaded = false, firstPage = true, before = null, queryResults = [], searchTerm = '';

  const request = (path, body) => api('social/' + path, body);
  const pathFor = id => 'conversations/' + encodeURIComponent(id);
  const friends = () => relationships.filter(relation => relation.status === 'accepted');
  const action = (name, run, css = 'secondary') => button(css, name, safe(run));
  const title = conversation => conversation.title ||
    conversation.profiles?.find(user => user.id !== state.me.id)?.name ||
    (conversation.lastMessage?.user !== state.me.id && conversation.lastMessage?.name) ||
    'Conversa direta';

  function remember(list) {
    for (const message of list) messages.set(message.id, message);
  }

  function refreshSoon() {
    clearTimeout(timer);
    timer = setTimeout(safe(refresh), 180);
  }

  function subscribe(source) {
    for (const event of ['ready', 'social-refresh', 'social-notification', 'social-message']) {
      source.addEventListener(event, () => {
        if (source === es) refreshSoon();
      });
    }
  }

  async function refresh() {
    const token = ++revision;
    const id = current;
    const [relations, listing] = await Promise.all([request('relationships'), request('conversations')]);
    if (token !== revision) return;
    relationships = relations.relationships;
    blocks = relations.blocks;
    conversations = listing.conversations;
    loaded = true;
    const rail = $('home');
    const unread = conversations.reduce((sum, item) => sum + item.unread, 0);
    rail.dataset.unread = unread ? String(unread) : '';
    rail.setAttribute('aria-label', unread ? 'Início, ' + unread + ' mensagens não lidas' : 'Início');
    if (id && !conversations.some(item => item.id === id)) {
      current = undefined;
      messages.clear();
      before = null;
      drafts.delete(id);
    }
    if (!render() || !id || id !== current) return;
    let page;
    try {
      page = await request(pathFor(id) + '/messages');
    } catch (error) {
      if (error.status !== 404) throw error;
      if (current === id) {
        current = undefined;
        messages.clear();
        render();
      }
      return;
    }
    if (token !== revision || current !== id) return;
    if (firstPage) {
      before = page.nextBefore;
      firstPage = false;
    }
    remember(page.messages);
    render();
    await markRead(id);
  }

  async function markRead(id) {
    if (current !== id || gid || settingsPage || document.visibilityState !== 'visible') return;
    const conversation = conversations.find(item => item.id === id);
    const through = Array.from(messages.values()).reduce((max, message) => Math.max(max, message.seq), 0);
    if (conversation && through > conversation.lastRead && conversation.unread) {
      await request(pathFor(id) + '/read', {through});
    }
  }

  function isViewingConversation(id) {
    return !gid && current === id;
  }

  function open(id) {
    current = id;
    revision++;
    firstPage = true;
    messages.clear();
    before = null;
    $('app').classList.remove('show-sidebar');
    render();
    if (innerWidth <= 680) $('content').querySelector('h1')?.focus();
    refreshSoon();
  }

  async function relationship(id, operation) {
    if (operation === 'block' && !confirm('Bloquear este usuário?')) return false;
    await request('relationships', {user: id, action: operation});
    queryResults = queryResults.filter(user => operation !== 'block' || user.id !== id);
    await refresh();
    return true;
  }

  async function profileActions(user, close) {
    if (!user?.id || user.id === state.me.id) return [];
    const relations = loaded ? {relationships, blocks} : await request('relationships');
    const relation = relations.relationships.find(item => item.user?.id === user.id);
    const run = operation => async () => { if (await relationship(user.id, operation)) close(); };
    if (relations.blocks.includes(user.id)) return [profileAction('Desbloquear', 'unlock', run('unblock'))];
    const options = [];
    if (relation?.status === 'accepted') {
      options.push(
        profileAction('Enviar mensagem privada', 'messageCircle', async () => { await direct(user); close(); }),
        profileAction('Remover amigo', 'userMinus', run('remove')),
      );
    } else if (relation?.status === 'pending') {
      if (relation.to === state.me.id) {
        options.push(profileAction('Aceitar solicitação', 'check', run('accept')),
          profileAction('Recusar solicitação', 'x', run('decline')));
      } else options.push(profileAction('Cancelar solicitação', 'x', run('cancel')));
    } else options.push(profileAction('Adicionar amigo', 'userPlus', run('request')));
    options.push(profileAction('Bloquear usuário', 'ban', run('block')));
    return options;
  }

  function userRow(user, controls) {
    const row = el('div', 'vox-social-person');
    const details = el('div', 'vox-social-person-info');
    details.append(el('strong', '', user.name), el('small', '', '@' + user.username + ' · ' + (user.online ? 'Online' : 'Offline')));
    const profile = bindUserContext(button('vox-social-person-profile', '', null), user);
    profile.append(avatar(user.name, false, user.online, user.avatar), details);
    row.append(profile, ...controls);
    return row;
  }

  async function direct(user) {
    const result = await request('conversations', {kind: 'direct', participants: [user.id]});
    if (!conversations.some(item => item.id === result.conversation.id)) conversations.unshift(result.conversation);
    if (gid || settingsPage) $('home').click();
    open(result.conversation.id);
  }

  function makeGroup() {
    const headline = field('Nome da conversa', 'title', 'Nome do grupo');
    headline.querySelector('input').minLength = 2;
    headline.querySelector('input').maxLength = 60;
    const choices = friends().map(({user}) => {
      const label = el('label', 'check-label');
      const check = el('input');
      check.type = 'checkbox';
      check.name = 'participant';
      check.value = user.id;
      label.append(check, document.createTextNode(user.name + ' (@' + user.username + ')'));
      return label;
    });
    modal('Nova conversa em grupo', 'Selecione entre 2 e 19 amigos.', [headline, ...choices], 'Criar', async form => {
      const result = await request('conversations', {kind: 'group', title: form.get('title'), participants: form.getAll('participant')});
      conversations.unshift(result.conversation);
      open(result.conversation.id);
    });
  }

  function renderSidebar() {
    const node = $('channels');
    const signature = JSON.stringify([filter, current, conversations.map(({id, title, unread, artwork, profiles}) => [id, title, unread, artwork, profiles]), relationships, loaded]);
    if (node.dataset.socialSignature === signature && node.querySelector('.vox-social-nav')) return;
    node.dataset.socialSignature = signature;
    const nav = el('nav', 'vox-social-nav');
    nav.setAttribute('aria-label', 'Área social');
    const incoming = relationships.filter(item => item.status === 'pending' && item.to === state.me.id).length;
    for (const [key, label] of [['all', 'Amigos'], ['requests', 'Solicitações' + (incoming ? ' (' + incoming + ')' : '')], ['blocked', 'Bloqueados']]) {
      const option = action(label, () => {
        current = undefined;
        messages.clear();
        filter = key;
        $('app').classList.remove('show-sidebar');
        render();
        if (innerWidth <= 680) $('content').querySelector('h1')?.focus();
      }, 'channel');
      if (!current && key === filter) option.setAttribute('aria-current', 'page');
      nav.append(option);
    }
    const head = el('div', 'channel-section');
    head.append(el('span', '', 'Conversas privadas'), action('Novo grupo', makeGroup, 'channel vox-social-new'));
    nav.append(head);
    for (const conversation of conversations) {
      const item = action(title(conversation), () => open(conversation.id), 'channel');
      const icon = artworkImage(conversation, 'icon');
      if (icon) item.prepend(icon);
      if (current === conversation.id) item.setAttribute('aria-current', 'page');
      if (conversation.unread) item.append(el('span', 'vox-social-unread', String(conversation.unread)));
      nav.append(item);
    }
    node.replaceChildren(nav);
  }

  let navOnlyUnread = false;

  function directory(root) {
    const section = el('section', 'vox-social-directory');
    const heading = {all: 'Amigos', requests: 'Solicitações', blocked: 'Bloqueados'};
    const title = el('h1', '', heading[filter]);
    title.tabIndex = -1;
    section.append(title);
    const form = el('form', 'vox-social-search');
    const input = el('input');
    input.type = 'search';
    input.value = searchTerm;
    input.addEventListener('input', () => { searchTerm = input.value; });
    input.placeholder = 'Buscar usuário';
    input.setAttribute('aria-label', input.placeholder);
    input.minLength = 2;
    input.maxLength = 24;
    input.required = true;
    const lookup = el('button', 'primary', 'Buscar');
    const results = el('div');
    results.setAttribute('aria-live', 'polite');
    form.append(input, lookup);
    function showResults() {
      results.replaceChildren(...queryResults.map(user => {
        const relation = relationships.find(item => item.user.id === user.id);
        return userRow(user, [
          ...(relation ? [] : [action('Adicionar', () => relationship(user.id, 'request'))]),
          action('Bloquear', () => relationship(user.id, 'block')),
        ]);
      }));
    }
    form.onsubmit = safe(async event => {
      event.preventDefault();
      lookup.disabled = true;
      try {
        queryResults = (await request('users?q=' + encodeURIComponent(input.value.trim()))).users;
        showResults();
        if (!queryResults.length) results.append(el('p', 'empty', 'Nenhum usuário encontrado.'));
      } finally {
        lookup.disabled = false;
      }
    });
    section.append(form, results);
    showResults();
    if (filter === 'blocked') {
      for (const id of blocks) {
        const row = el('div', 'vox-social-person');
        row.append(el('span', '', id), action('Desbloquear', () => relationship(id, 'unblock')));
        section.append(row);
      }
      if (!blocks.length) section.append(el('p', 'empty', loaded ? 'Nenhum usuário bloqueado.' : 'Carregando…'));
    } else {
      const items = filter === 'requests' ? relationships.filter(item => item.status === 'pending') : friends();
      for (const {user, to, status} of items) {
        const controls = status === 'accepted' ? [
          action('Conversar', () => direct(user)),
          action('Remover', () => relationship(user.id, 'remove')),
          action('Bloquear', () => relationship(user.id, 'block')),
        ] : to === state.me.id ? [
          action('Aceitar', () => relationship(user.id, 'accept')),
          action('Recusar', () => relationship(user.id, 'decline')),
        ] : [action('Cancelar', () => relationship(user.id, 'cancel'))];
        const row = userRow(user, controls);
        if (status === 'accepted') {
          row.classList.add('friend-row');
          controls[0].classList.add('friend-chat');
          controls[0].setAttribute('aria-label', 'Conversar com ' + user.name);
          controls[0].prepend(iconSvg('messageCircle'));
          const more = bindUserContext(button('friend-more', '•••', null), user);
          more.setAttribute('aria-label', 'Mais opções de ' + user.name);
          row.append(more);
        }
        section.append(row);
      }
      if (!items.length) section.append(el('p', 'empty', loaded ? 'Nenhum resultado nesta lista.' : 'Carregando…'));
    }
    root.replaceChildren(section);
  }

  function imageSource(attachment) {
    if (!attachment || !formats.has(attachment.mime) ||
        !/^\/api\/social\/images\/[a-f0-9-]{36}$/.test(attachment.url)) return null;
    return attachment.url;
  }

  function imageView(url, description) {
    const image = el('img');
    image.src = url;
    image.alt = description;
    return image;
  }

  function imageDialog(url, description, extra) {
    const dialog = el('dialog', 'vox-image-dialog');
    dialog.setAttribute('aria-label', description);
    dialog.append(imageView(url, description), extra, button('secondary', 'Fechar', () => dialog.close()));
    dialog.addEventListener('close', () => dialog.remove(), {once: true});
    document.body.append(dialog);
    dialog.showModal();
    return dialog;
  }

  function attachmentView(attachment) {
    const source = imageSource(attachment);
    if (!source) return null;
    const photo = imageView(source, 'Imagem anexada');
    photo.loading = 'lazy';
    const thumbnail = button('vox-image-thumb', '', () => {
      const download = el('a', 'secondary', 'Baixar imagem');
      download.href = source;
      download.download = 'voxora-' + attachment.id + '.' + formats.get(attachment.mime);
      imageDialog(source, 'Imagem anexada', download);
    }, 'Ampliar imagem');
    thumbnail.setAttribute('aria-label', 'Ampliar imagem');
    thumbnail.append(photo);
    return thumbnail;
  }

  function attachComposer(form, send, dropArea = form) {
    const file = el('input');
    file.type = 'file';
    file.accept = [...formats.keys()].join(',');
    file.hidden = true;
    let previewDialog;
    const preview = safe(image => {
      if (!image || previewDialog?.open) return;
      if (!formats.has(image.type) || !image.size || image.size > 5 * 1024 * 1024) {
        throw Error('Escolha uma imagem PNG, JPEG, WebP ou GIF de até 5 MiB.');
      }
      const objectUrl = URL.createObjectURL(image);
      const upload = action('Enviar imagem', async () => {
        upload.disabled = true;
        try {
          await send(image);
          dialog.close();
        } finally {
          upload.disabled = false;
        }
      }, 'primary');
      const dialog = imageDialog(objectUrl, 'Pré-visualização do anexo', upload);
      previewDialog = dialog;
      dialog.addEventListener('close', () => URL.revokeObjectURL(objectUrl), {once: true});
    });
    const attach = action('', () => file.click(), 'secondary vox-attach-icon');
    attach.title = 'Adicionar imagem';
    attach.setAttribute('aria-label', 'Adicionar imagem');
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    for (const [key, value] of Object.entries({viewBox:'0 0 24 24',width:'22',height:'22',fill:'none',stroke:'currentColor','stroke-width':'2','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'})) svg.setAttribute(key,value);
    const shape = document.createElementNS(svg.namespaceURI,'path');
    shape.setAttribute('d','M21 11v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8M3 16l5-5 5 5 3-3 5 5M19 3v6M16 6h6');
    svg.append(shape);
    attach.append(svg);
    form.prepend(attach, file);
    file.onchange = () => {
      preview(file.files[0]);
      file.value = '';
    };
    form.addEventListener('paste', event => {
      const image = [...(event.clipboardData?.files || [])].find(item => formats.has(item.type));
      if (!image) return;
      event.preventDefault();
      preview(image);
    });
    dropArea.addEventListener('dragover', event => {
      if (event.dataTransfer.types.includes('Files')) event.preventDefault();
    });
    dropArea.addEventListener('drop', event => {
      if (!event.dataTransfer.files.length) return;
      event.preventDefault();
      preview(event.dataTransfer.files[0]);
    });
  }

  async function upload(path, image) {
    const response = await fetch('/api/social/' + path, {
      method: 'POST', headers: {'Content-Type': image.type}, body: image,
    });
    const result = await response.json();
    if (!response.ok) throw Error(result.error || 'Falha ao enviar imagem.');
    return result;
  }

  function artworkControls(type, target) {
    const toolbar = el('div', 'vox-artwork-tools');
    for (const [slot, label] of [['icon', 'Ícone'], ['banner', 'Banner']]) {
      const path = 'artwork/' + type + '/' + encodeURIComponent(target.id) + '/' + slot;
      toolbar.append(action((target.artwork?.[slot] ? 'Trocar ' : 'Adicionar ') + label.toLowerCase(),
        () => cropArtwork(path, slot, label)));
      if (target.artwork?.[slot]) {
        toolbar.append(action('Remover ' + label.toLowerCase(), async () => {
          if (!confirm('Remover ' + label.toLowerCase() + '?')) return;
          await request(path + '?remove=1', {});
          await refreshArtwork(type);
        }));
      }
    }
    return toolbar;
  }

  async function refreshArtwork(type) {
    if (type === 'server') setState(await api('state'));
    else await refresh();
  }

  function cropArtwork(path, slot, label) {
    const dialog = el('dialog', 'vox-image-dialog');
    dialog.setAttribute('aria-label', 'Recortar ' + label.toLowerCase());
    const file = el('input');
    file.type = 'file';
    file.accept = [...formats.keys()].join(',');
    file.setAttribute('aria-label', 'Selecionar imagem');
    const canvas = el('canvas');
    canvas.width = slot === 'icon' ? 384 : 960;
    canvas.height = slot === 'icon' ? 384 : 320;
    canvas.setAttribute('aria-label', 'Prévia do recorte');
    const controls = el('div', 'vox-crop-controls');
    const sliders = [['Zoom', 1, 3, 1], ['Horizontal', 0, 1, .5], ['Vertical', 0, 1, .5]].map(([name, min, max, initial]) => {
      const wrapper = el('label', '', name);
      const input = el('input');
      input.type = 'range';
      input.min = min;
      input.max = max;
      input.step = .01;
      input.value = initial;
      input.oninput = draw;
      wrapper.append(input);
      controls.append(wrapper);
      return input;
    });
    let bitmap, revision = 0;
    const context = canvas.getContext('2d');
    function draw() {
      if (!bitmap) return;
      const [zoom, x, y] = sliders.map(input => Number(input.value));
      const scale = Math.max(canvas.width / bitmap.width, canvas.height / bitmap.height) * zoom;
      const width = canvas.width / scale, height = canvas.height / scale;
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, (bitmap.width - width) * x, (bitmap.height - height) * y, width, height,
        0, 0, canvas.width, canvas.height);
    }
    const save = action('Salvar recorte', async () => {
      save.disabled = true;
      file.disabled = true;
      try {
        const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
        if (!blob) throw Error('Não foi possível gerar o recorte.');
        await upload(path, blob);
        dialog.close();
        await refreshArtwork(path.startsWith('artwork/server/') ? 'server' : 'conversation');
      } finally {
        file.disabled = false;
        save.disabled = !bitmap;
      }
    }, 'primary');
    save.disabled = true;
    file.onchange = safe(async () => {
      const selected = file.files[0];
      const version = ++revision;
      bitmap?.close();
      bitmap = undefined;
      save.disabled = true;
      canvas.hidden = controls.hidden = true;
      if (!selected) return;
      if (!formats.has(selected.type) || selected.size > 5 * 1024 * 1024) throw Error('Escolha uma imagem de até 5 MiB.');
      const decoded = await createImageBitmap(selected);
      if (!dialog.open || version !== revision) { decoded.close(); return; }
      if (decoded.width > 4096 || decoded.height > 4096) {
        decoded.close();
        throw Error('Use uma imagem de até 4.096 pixels por dimensão.');
      }
      bitmap = decoded;
      canvas.hidden = controls.hidden = false;
      draw();
      save.disabled = false;
    });
    canvas.hidden = controls.hidden = true;
    dialog.append(file, canvas, controls, save, button('secondary', 'Cancelar', () => dialog.close()));
    dialog.addEventListener('close', () => { bitmap?.close(); dialog.remove(); }, {once: true});
    document.body.append(dialog);
    dialog.showModal();
  }

  function artworkImage(target, slot) {
    const url = imageSource(target?.artwork?.[slot]);
    if (!url) return null;
    const image = imageView(url, '');
    image.className = 'vox-artwork-' + slot;
    return image;
  }

  function serverArtwork(group) {
    const mount = $('server-artwork');
    refreshRegion(mount, [group?.id, group?.owner, group?.artwork], () => {
      mount.replaceChildren();
      if (!group) return;
      const banner = artworkImage(group, 'banner');
      if (banner) mount.append(banner);
      if (group.owner === state.me.id) mount.append(artworkControls('server', group));
    });
  }

  function chat(root, conversation) {
    const id = conversation.id;
    let panel = root.querySelector('.vox-social-chat');
    if (panel?.dataset.conversation !== id) {
      panel = el('section', 'vox-social-chat');
      panel.dataset.conversation = id;
      const header = el('header', 'vox-social-chat-head');
      const heading = el('h1', '', title(conversation));
      heading.tabIndex = -1;
      header.append(heading);
      if (conversation.kind === 'group') {
        header.append(action('Sair da conversa', async () => {
          if (!confirm('Sair desta conversa?')) return;
          await request(pathFor(id) + '/leave', {});
          open(undefined);
        }));
      }
      const history = el('div', 'vox-social-history');
      history.setAttribute('role', 'log');
      history.setAttribute('aria-label', 'Histórico da conversa');
      const form = el('form', 'composer');
      const input = el('input');
      input.placeholder = 'Escrever mensagem';
      input.setAttribute('aria-label', 'Mensagem');
      input.maxLength = 2000;
      input.value = drafts.get(id) || '';
      input.addEventListener('input', () => drafts.set(id, input.value));
      const submit = el('button', 'primary', 'Enviar');
      form.append(input, submit);
      form.onsubmit = safe(async event => {
        event.preventDefault();
        const text = input.value;
        if (!text.trim() || submit.disabled) return;
        submit.disabled = true;
        try {
          const {message} = await request(pathFor(id) + '/messages', {text});
          if (input.value === text) {
            input.value = '';
            drafts.delete(id);
          }
          if (id === current) {
            remember([message]);
            render();
          }
          refreshSoon();
        } finally {
          submit.disabled = false;
        }
      });
      attachComposer(form, async image => {
        const {message} = await upload(pathFor(id) + '/image', image);
        if (id === current) {
          remember([message]);
          render();
        }
        refreshSoon();
      }, panel);
      panel.append(header, el('div', 'vox-chat-artwork'), history, form);
      root.replaceChildren(panel);
    }
    panel.querySelector('h1').textContent = title(conversation);
    const appearance = panel.querySelector('.vox-chat-artwork');
    refreshRegion(appearance, [conversation.owner, conversation.ownerVote, conversation.profiles, conversation.artwork], () => {
      appearance.replaceChildren();
      const banner = artworkImage(conversation, 'banner');
      if (banner) appearance.append(banner);
      if (conversation.kind !== 'group') return;
      if (conversation.owner === state.me.id) appearance.append(artworkControls('conversation', conversation));
      const settling = !conversation.owner;
      if ((settling || conversation.owner === state.me.id) && (settling || conversation.participants.length > 1)) {
        const label = settling ? 'Indicar proprietário' : 'Transferir propriedade';
        appearance.append(action(label, () => {
          const wrapper = el('label', '', 'Integrante');
          const select = el('select');
          select.name = 'successor';
          for (const profile of conversation.profiles) {
            if (!settling && profile.id === state.me.id) continue;
            const option = el('option', '', profile.name + ' (@' + profile.username + ')');
            option.value = profile.id;
            select.append(option);
          }
          if (conversation.ownerVote) select.value = conversation.ownerVote;
          wrapper.append(select);
          modal(label, settling
            ? 'Todos os integrantes precisam indicar a mesma pessoa.'
            : 'O integrante selecionado passará a administrar a aparência do grupo.',
          [wrapper], 'Confirmar', async fields => {
            const {conversation: updated} = await request(pathFor(id) + '/owner', {user: fields.get('successor')});
            conversations = conversations.map(item => item.id === id ? updated : item);
            render();
          });
        }));
      }
    });
    const history = panel.querySelector('.vox-social-history');
    const list = [...messages.values()].sort((a, b) => a.seq - b.seq);
    const users = new Map(conversation.profiles?.map(user => [user.id, user]));
    const signature = JSON.stringify([list, before, [...users]]);
    if (history.dataset.signature === signature) return;
    const atEnd = history.scrollHeight - history.scrollTop - history.clientHeight < 80;
    history.dataset.signature = signature;
    const older = before ? [action('Carregar mensagens anteriores', async () => {
      const position = history.scrollHeight - history.scrollTop;
      const {messages: previous, nextBefore} = await request(pathFor(id) + '/messages?before=' + before);
      if (id !== current) return;
      remember(previous);
      before = nextBefore;
      render();
      history.scrollTop = history.scrollHeight - position;
    })] : [];
    history.replaceChildren(...older, ...list.map(message => {
      const author = message.user === state.me.id ? state.me : users.get(message.user);
      const name = author?.name || message.name;
      const row = el('article', 'message');
      const body = el('div', 'message-body');
      const date = new Date(message.time);
      const time = el('time', '', date.toLocaleString('pt-BR', {dateStyle: 'short', timeStyle: 'short'}));
      time.dateTime = date.toISOString();
      const meta = el('div');
      const profileName = author ? bindUserContext(button('message-profile-name', name, null), author) : el('strong', '', name);
      meta.append(profileName, time);
      body.append(meta);
      if (message.text) body.append(el('p', '', message.text));
      const attachment = attachmentView(message.attachment);
      if (attachment) body.append(attachment);
      const photo = avatar(name, false, author?.online, author?.avatar);
      if (author) {
        const profile = bindUserContext(button('message-profile-avatar', '', null), author);
        profile.setAttribute('aria-label', 'Abrir perfil de ' + name);
        profile.append(photo);
        row.append(profile, body);
      } else row.append(photo, body);
      return row;
    }));
    if (atEnd) history.scrollTop = history.scrollHeight;
  }

  function render() {
    if (!state || gid || settingsPage) {
      $('app').classList.remove('vox-social-directory-open');
      return false;
    }
    renderSidebar();
    const root = $('content');
    const conversation = conversations.find(item => item.id === current);
    $('group-name').textContent = 'Conexões';
    $('channel-name').textContent = conversation ? title(conversation) : 'Conexões';
    $('channel-sub').textContent = conversation?.kind === 'group' ? 'Conversa em grupo' : 'Amigos e conversas privadas';
    $('members-toggle').hidden = !conversation;
    $('app').classList.toggle('vox-social-directory-open', !conversation);
    syncPanelControls();
    $('member-count').textContent = conversation?.participants.length || 0;
    const roster = $('member-list');
    const users = new Map(conversation?.profiles?.map(user => [user.id, user]));
    refreshRegion(roster, ['social', conversation?.participants, [...users]], () => {
      roster.replaceChildren(...(conversation?.participants || []).map(id => {
        const user = id === state.me.id ? state.me : users.get(id);
        const name = user?.name || 'Participante';
        const row = user ? bindUserContext(button('member member-profile', '', null), user) : el('div', 'member');
        row.append(avatar(name, false, user?.online, user?.avatar), el('span', '', name));
        return row;
      }));
    });
    if (conversation) {
      chat(root, conversation);
    } else {
      const signature = JSON.stringify([filter, relationships, blocks, loaded, queryResults]);
      if (!root.querySelector('.vox-social-directory') || root.dataset.directory !== signature) {
        root.dataset.directory = signature;
        const hadSearchFocus = document.activeElement === root.querySelector('input[type=search]');
        directory(root);
        if (hadSearchFocus) root.querySelector('input[type=search]').focus();
      }
    }
    return true;
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && current) refreshSoon();
  });

  return {subscribe, render, refreshSoon, attachComposer, attachmentView, upload, artworkImage, serverArtwork,
    isViewingConversation, profileActions};
})();
