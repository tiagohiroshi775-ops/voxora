'use strict';

const assert = require('node:assert/strict');
const {chromium, devices} = require('playwright');
const {launchOptions, trackPage} = require('./browser-runtime.cjs');

const origin = process.env.VOXORA_TEST_ORIGIN;
const portrait = {width:320, height:568};
const landscape = {width:568, height:320};
const button = (scope, name) => scope.getByRole('button', {name, exact:true});

async function post(context, route, data) {
  const response = await context.request.post(origin + '/api/' + route, {data});
  assert.equal(response.status(), 200, route);
  return response.json();
}

async function fit(locator, label) {
  await locator.scrollIntoViewIfNeeded();
  const bounds = await locator.boundingBox();
  const {width, height} = locator.page().viewportSize();
  assert.ok(bounds && bounds.width > 0 && bounds.height > 0 &&
    bounds.x >= -1 && bounds.x + bounds.width <= width + 1 &&
    bounds.y >= -1 && bounds.y + bounds.height <= height + 1,
  label + ' exceeds the ' + width + ' × ' + height + ' viewport: ' + JSON.stringify(bounds));
}

async function touchTarget(locator, label) {
  await fit(locator, label);
  const target = await locator.evaluate(element => {
    const {x, y, width, height} = element.getBoundingClientRect();
    return {width, height, reachable: element.contains(document.elementFromPoint(x + width / 2, y + height / 2))};
  });
  assert.ok(target.width >= 44 && target.height >= 44, label + ' needs a 44 px touch target');
  assert.ok(target.reachable, label + ' is covered by another element');
}

async function composer(page, input, message) {
  await fit(input, 'message input');
  const attach = button(page.locator('.composer'), 'Adicionar imagem');
  await touchTarget(attach, 'attachment picker');
  assert.equal(await attach.locator('svg').count(), 1);
  assert.equal((await attach.textContent()).trim(), '');
  await input.fill(message);
  const send = button(page.locator('.composer'), 'Enviar');
  await touchTarget(send, 'send button');
  await send.tap();
  await page.getByText(message, {exact:true}).waitFor();
}

async function installation(browser) {
  const context = await browser.newContext({...devices['iPhone 13'], viewport:portrait});
  try {
    const page = await context.newPage();
    await page.goto(origin);
    await button(page, 'Instalar Voxora no celular').tap();
    await page.getByRole('dialog').getByText(/No Safari, toque em Compartilhar/).waitFor();
    await button(page, 'Entendi').tap();
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    await post(context, 'register', {username:'mobile_qa_ios', password:'test-only-voxora-42'});
    await page.reload();
    await page.locator('#app').waitFor();
    const menu = button(page, 'Navegação');
    await touchTarget(menu, 'iPhone navigation');
    await menu.tap();
    const closeMenu = button(page, 'Fechar navegação');
    await touchTarget(closeMenu, 'iPhone navigation dismissal');
    await closeMenu.tap();
    assert.equal(await menu.getAttribute('aria-expanded'), 'false');
    await page.setViewportSize(landscape);
    await touchTarget(page.locator('#rail-settings'), 'iPhone landscape settings');
    await context.setOffline(true);
    await page.reload({waitUntil:'domcontentloaded'});
    await page.getByRole('heading', {name:'Voxora está offline'}).waitFor();
  } finally {
    await context.close();
  }
}

async function main() {
  assert.match(origin || '', /^http:\/\/127\.0\.0\.1:\d+$/);
  const browser = await chromium.launch({...launchOptions(), args:[
    '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
  ]});
  try {
    const mobile = await browser.newContext({...devices['Pixel 7'], viewport:portrait});
    const desktop = await browser.newContext({viewport:{width:1280, height:800}});
    const third = await browser.newContext();
    for (const context of [mobile, desktop]) {
      await context.grantPermissions(['microphone', 'camera']);
      await context.route(origin + '/api/ice', route => route.fulfill({json:{iceServers:[]}}));
    }
    const [viewer, sender, extra] = await Promise.all([mobile, desktop, third].map((context, index) =>
      post(context, 'register', {username:'mobile_qa_' + index, password:'test-only-voxora-42'})));
    for (const [context, user] of [[desktop, sender], [third, extra]]) {
      await post(mobile, 'social/relationships', {user:user.me.id, action:'request'});
      await post(context, 'social/relationships', {user:viewer.me.id, action:'accept'});
    }
    await post(mobile, 'social/conversations', {kind:'direct', participants:[sender.me.id]});
    const longName = 'ConversaComTítuloLongoParaTestarQuebraNoCelular';
    await post(mobile, 'social/conversations', {kind:'group', title:longName, participants:[sender.me.id, extra.me.id]});
    const {state} = await post(desktop, 'groups', {name:'Servidor móvel de QA'});
    const server = state.groups[0];
    const textChannel = server.channels.find(channel => channel.type === 'text');
    const voiceChannel = server.channels.find(channel => channel.type === 'voice');
    for (let i = 0; i < 8; i++) await post(mobile, 'groups', {name:'Servidor extra ' + (i + 1)});
    await post(mobile, 'invite', {code:server.code});

    const page = trackPage(await mobile.newPage(), 'mobile viewer');
    const other = trackPage(await desktop.newPage(), 'desktop sender');
    await other.addInitScript(() => {
      navigator.mediaDevices.getDisplayMedia = async () => {
        const canvas = document.createElement('canvas');
        canvas.width = 640;
        canvas.height = 360;
        const paint = canvas.getContext('2d');
        const stream = canvas.captureStream(15);
        let frame = 0;
        const timer = setInterval(() => {
          if (stream.getVideoTracks()[0].readyState === 'ended') return clearInterval(timer);
          paint.fillStyle = frame++ % 2 ? '#147696' : '#803cad';
          paint.fillRect(0, 0, canvas.width, canvas.height);
        }, 66);
        return stream;
      };
    });
    await page.addInitScript(() => {
      Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', {value:undefined});
    });
    await page.goto(origin);
    await page.locator('#app').waitFor();
    await page.locator('#connection-dot.connected').waitFor({state:'attached'});
    const menu = button(page, 'Navegação');
    const social = page.getByRole('navigation', {name:'Área social'});
    await touchTarget(menu, 'navigation toggle');
    await menu.tap();
    const closeMenu = button(page, 'Fechar navegação');
    await touchTarget(closeMenu, 'navigation dismissal');
    await closeMenu.tap();
    assert.equal(await menu.getAttribute('aria-expanded'), 'false');
    await menu.tap();
    await button(social, sender.me.name).tap();
    assert.equal(await menu.getAttribute('aria-expanded'), 'false');
    await composer(page, page.getByRole('textbox', {name:'Mensagem', exact:true}), 'Privada móvel');
    await menu.tap();
    await button(social, longName).tap();
    await composer(page, page.getByRole('textbox', {name:'Mensagem', exact:true}), 'Grupo móvel');
    await page.setViewportSize(landscape);
    await composer(page, page.getByRole('textbox', {name:'Mensagem', exact:true}), 'Grupo em paisagem');
    await touchTarget(page.locator('#rail-settings'), 'landscape settings with a populated server list');
    await page.setViewportSize(portrait);
    await button(page, server.name).tap();
    await button(page.locator('#channels'), textChannel.name).tap();
    await composer(page, page.getByRole('textbox', {name:'Mensagem em #' + textChannel.name}), 'Canal móvel');
    await menu.tap();
    await button(page.locator('#channels'), voiceChannel.name).tap();
    await button(page, 'Entrar na chamada').tap();
    await page.locator('#call-dock').waitFor();
    for (const id of ['mute', 'deafen', 'share', 'camera', 'voice-settings', 'leave']) {
      await touchTarget(page.locator('#' + id), id + ' call control');
    }
    await page.locator('#share').tap();
    await page.getByRole('status').getByText(/Compartilhamento de tela indisponível/).waitFor();
    await page.locator('#camera').tap();
    await page.waitForFunction(() => document.querySelector('.camera-video')?.videoWidth > 0);
    await fit(page.locator('.camera-video'), 'local camera');

    await other.goto(origin);
    await other.locator('#connection-dot.connected').waitFor({state:'attached'});
    await other.locator('.group-button').click();
    await button(other.locator('#channels'), voiceChannel.name).click();
    await button(other, 'Entrar na chamada').click();
    await other.locator('#call-dock').waitFor();
    await other.locator('#share').click();
    await button(page, 'Assistir transmissão').tap();
    const card = page.locator('.stream-card');
    await card.waitFor();
    if (process.env.VOXORA_QA_MOBILE_REAL_MEDIA === '1') {
      try {
        await page.waitForFunction(() => document.querySelector('.stream-card video')?.videoWidth > 0);
      } catch (error) {
        const mediaState = () => Array.from(peers.values(), peer => ({
          connection:peer.pc.connectionState, ice:peer.pc.iceConnectionState,
          negotiated:peer.pc.getTransceivers().map(({currentDirection, sender, receiver}) => ({
            currentDirection, sending:sender.track?.kind, receiving:receiver.track?.readyState,
          })),
        }));
        console.error('Mobile stream negotiation', await other.evaluate(mediaState), await page.evaluate(mediaState));
        throw error;
      }
    } else {
      // Exercise the mobile player geometry even on branches that lack the call negotiation fixes.
      await card.locator('video').evaluate(video => {
        const sample = document.createElement('canvas');
        sample.width = 320;
        sample.height = 180;
        const stream = sample.captureStream(15);
        sample.getContext('2d').fillRect(0, 0, sample.width, sample.height);
        remote.set(video.closest('.stream-card').dataset.peer, {video:stream});
        video.srcObject = stream;
      });
    }
    await button(card, 'Configurações da transmissão').tap();
    const quality = card.getByRole('combobox', {name:'Qualidade da transmissão'});
    await fit(quality, 'stream quality control');
    assert.ok(await quality.evaluate(select => {
      const rect = select.getBoundingClientRect();
      return document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === select;
    }), 'the quality control is clipped');
    await quality.selectOption('240');
    await card.getByRole('combobox', {name:'Taxa de quadros da transmissão'}).selectOption('30');
    await button(card, 'Configurações da transmissão').tap();
    await button(card, 'Tela cheia').tap();
    await fit(button(page, 'Sair da tela cheia'), 'fullscreen exit');
    await button(page, 'Sair da tela cheia').tap();
    await page.setViewportSize(landscape);
    await fit(page.locator('#leave'), 'landscape hang-up control');
    await page.locator('#leave').tap();
    await page.locator('#call-dock').waitFor({state:'hidden'});
    await installation(browser);
    console.log('Mobile Chromium: server and social chats, touch call controls, camera, stream viewer, PWA instructions and offline page.');
  } finally {
    await browser.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
