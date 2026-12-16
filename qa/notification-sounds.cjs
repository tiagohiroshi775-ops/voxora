'use strict';

const assert = require('node:assert/strict');
const {chromium} = require('playwright');
const {launchOptions} = require('./browser-runtime.cjs');

const origin = process.env.VOXORA_TEST_ORIGIN;
const messageNotes = [740, 988];
const ringNotes = [440, 554, 660, 554];

function observeAudio() {
  window.qaTones = [];
  window.qaPermissionRequests = 0;
  Object.defineProperty(Notification, 'permission', {get: () => 'denied'});
  Notification.requestPermission = async () => {
    window.qaPermissionRequests++;
    return 'denied';
  };
  const originalStart = OscillatorNode.prototype.start;
  const originalStop = OscillatorNode.prototype.stop;
  const tones = new WeakMap();
  OscillatorNode.prototype.start = function (...args) {
    const tone = {hz: this.frequency.value, interrupted: false};
    tones.set(this, tone);
    window.qaTones.push(tone);
    return originalStart.apply(this, args);
  };
  OscillatorNode.prototype.stop = function (...args) {
    if (!args.length && tones.has(this)) tones.get(this).interrupted = true;
    return originalStop.apply(this, args);
  };
}

async function main() {
  assert.ok(origin?.startsWith('http://127.0.0.1:'));
  const browser = await chromium.launch(launchOptions());
  try {
    async function api(context, path, data) {
      const res = await context.request.post(origin + '/api/' + path, {data});
      assert.equal(res.status(), 200, path);
      return res.json();
    }
    async function createUser(username) {
      const context = await browser.newContext({viewport: {width: 1440, height: 900}});
      await context.route('**/api/ice', route => route.fulfill({json: {iceServers: []}}));
      const {me} = await api(context, 'register', {username, password: 'test-only-notification-1234'});
      return {context, username, id: me.id};
    }
    async function openApp(user) {
      const page = await user.context.newPage();
      await page.addInitScript(observeAudio);
      await page.goto(origin);
      await page.locator('#connection-dot.connected').waitFor({state: 'attached'});
      await page.evaluate(() => {
        window.qaEvents = [];
        for (const name of ['message-notice', 'social-notification', 'social-message']) {
          es.addEventListener(name, e => window.qaEvents.push({name, data: JSON.parse(e.data)}));
        }
      });
      return page;
    }
    const expectNotes = async (page, notes) => {
      if (notes.length) await page.waitForFunction(size => window.qaTones.length >= size, notes.length);
      assert.deepEqual(await page.evaluate(() => window.qaTones.map(tone => tone.hz)), notes);
      await page.evaluate(() => { window.qaTones.length = 0; });
    };
    const onMessage = (page, name, id) => page.waitForFunction(({name, id}) =>
      window.qaEvents.some(event => event.name === name && (event.data.id || event.data.message?.id) === id),
    {name, id});

    const host = await createUser('audio_host');
    const guest = await createUser('audio_guest');
    const third = await createUser('audio_third');
    for (const friend of [guest, third]) {
      await api(host.context, 'social/relationships', {user: friend.id, action: 'request'});
      await api(friend.context, 'social/relationships', {user: host.id, action: 'accept'});
    }
    const {conversation: direct} = await api(host.context, 'social/conversations', {kind: 'direct', participants: [guest.id]});
    const {conversation: chatGroup} = await api(host.context, 'social/conversations', {
      kind: 'group', title: 'Conversa de QA', participants: [guest.id, third.id],
    });
    const {state: {groups: [server]}} = await api(host.context, 'groups', {name: 'Servidor de QA'});
    await api(guest.context, 'invite', {code: server.code});
    const textChannel = server.channels.find(channel => channel.type === 'text').id;
    const voiceChannel = server.channels.find(channel => channel.type === 'voice').id;
    const hostPage = await openApp(host);
    const guestPage = await openApp(guest);
    const socialMessage = async (conversation, text) => {
      const {message} = await api(host.context, 'social/conversations/' + conversation.id + '/messages', {text});
      await onMessage(guestPage, 'social-notification', message.id);
      await onMessage(hostPage, 'social-message', message.id);
      return message;
    };

    await socialMessage(direct, 'Antes de interagir');
    assert.equal(await guestPage.evaluate(() => notificationContext), null);
    await guestPage.locator('#home[data-unread="1"]').waitFor();
    await expectNotes(guestPage, []);
    await hostPage.locator('#home').click();
    await hostPage.waitForFunction(() => notificationContext?.state === 'running');
    await guestPage.locator('#home').click();
    await guestPage.waitForFunction(() => notificationContext?.state === 'running');
    await expectNotes(guestPage, []);

    const acknowledged = await socialMessage(direct, 'Mensagem privada');
    await expectNotes(guestPage, messageNotes);
    await expectNotes(hostPage, []);
    await guestPage.evaluate(({conversation, message}) => {
      const data = JSON.stringify({conversation, seq: message.seq, id: message.id});
      es.dispatchEvent(new MessageEvent('social-notification', {data}));
    }, {conversation: direct.id, message: acknowledged});
    await expectNotes(guestPage, []);
    await socialMessage(chatGroup, 'Mensagem em grupo');
    await expectNotes(guestPage, messageNotes);

    const nav = guestPage.getByRole('navigation', {name: 'Área social'});
    await nav.getByRole('button', {name: new RegExp(host.username)}).click();
    await guestPage.bringToFront();
    await guestPage.waitForFunction(() => document.visibilityState === 'visible' && document.hasFocus());
    await socialMessage(direct, 'Conversa já em foco');
    await guestPage.getByRole('log', {name: 'Histórico da conversa'}).getByText('Conversa já em foco').waitFor();
    await expectNotes(guestPage, []);

    const notice = await api(host.context, 'message', {group: server.id, channel: textChannel, text: 'Mensagem do servidor'});
    const thread = notice.state.groups[0].channels.find(channel => channel.id === textChannel);
    await onMessage(guestPage, 'message-notice', thread.messages.at(-1).id);
    await expectNotes(guestPage, messageNotes);

    await guestPage.locator('#rail-settings').click();
    await guestPage.getByRole('button', {name: 'Sons', exact: true}).click();
    const messageSetting = guestPage.getByRole('checkbox', {name: 'Som de mensagens'});
    const ringSetting = guestPage.getByRole('checkbox', {name: 'Toque de ligação'});
    await messageSetting.uncheck();
    await socialMessage(chatGroup, 'Mensagens silenciadas');
    await expectNotes(guestPage, []);
    const hostClient = await hostPage.evaluate(() => client);
    await api(host.context, 'voice', {client: hostClient, call:'fixture-call-notification-host', group: server.id, channel: voiceChannel});
    const invite = () => api(host.context, 'call-invite', {
      client: hostClient, group: server.id, channel: voiceChannel, target: guest.id,
    });
    await invite();
    await guestPage.locator('#incoming-call').waitFor({state: 'visible'});
    await guestPage.waitForFunction(size => window.qaTones.length === size, ringNotes.length);
    await guestPage.locator('#decline-call').click();
    await guestPage.locator('#incoming-call').waitFor({state: 'hidden'});
    assert.equal(await guestPage.evaluate(() => ringTimer), null);
    assert.ok(await guestPage.evaluate(() => window.qaTones.some(tone => tone.interrupted)));
    await expectNotes(guestPage, ringNotes);
    await messageSetting.check();
    await ringSetting.uncheck();
    await invite();
    await guestPage.locator('#incoming-call').waitFor({state: 'visible'});
    await expectNotes(guestPage, []);
    await guestPage.locator('#decline-call').click();
    await socialMessage(chatGroup, 'Toque e mensagens independentes');
    await expectNotes(guestPage, messageNotes);
    await guestPage.getByRole('slider', {name: 'Volume das notificações'}).fill('0');
    await socialMessage(chatGroup, 'Volume zerado');
    await expectNotes(guestPage, []);
    assert.equal(await guestPage.evaluate(() => Notification.permission), 'denied');
    assert.equal(await guestPage.evaluate(() => window.qaPermissionRequests), 0);
    console.log('Sons verificados: gesto, mensagens privadas/em grupo/de canal, foco, duplicatas, toque, preferências e permissões.');
  } finally {
    await browser.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
