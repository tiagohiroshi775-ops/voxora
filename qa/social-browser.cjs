'use strict';

const assert = require('node:assert/strict');
const {randomBytes} = require('node:crypto');
const {mkdtemp, writeFile, rm} = require('node:fs/promises');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {chromium} = require('playwright');
const sharp = require('sharp');

const {launchOptions} = require('./browser-runtime.cjs');
const origin = process.env.VOXORA_TEST_ORIGIN;
const button = (scope, name) => scope.getByRole('button', {name, exact: true});
const png = color => sharp({create: {width: 32, height: 24, channels: 3, background: color}}).png().toBuffer();

async function main() {
  const browser = await chromium.launch(launchOptions());
  const suffix = randomBytes(3).toString('hex');
  try {
    const users = await Promise.all(['ana', 'bia', 'caio', 'davi'].map(async prefix => {
      const name = prefix + suffix;
      const context = await browser.newContext({
        permissions: ['clipboard-read', 'clipboard-write'],
        viewport: {width: 1440, height: 900},
      });
      const response = await context.request.post(origin + '/api/register', {
        data: {username: name, password: 'teste-descartavel-1234'},
      });
      assert.equal(response.status(), 200);
      const {me} = await response.json();
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('dialog', dialog => dialog.accept());
      await page.goto(origin);
      await page.locator('#app').waitFor();
      return {context, page, name, id: me.id, errors};
    }));
    const [ana, bia, caio, davi] = users;
    const nav = user => user.page.getByRole('navigation', {name: 'Área social'});
    const findUser = async (actor, target) => {
      await actor.page.getByRole('searchbox').fill(target.name);
      await button(actor.page, 'Buscar').click();
      const row = actor.page.locator('.vox-social-person').filter({hasText: '@' + target.name});
      await row.waitFor();
      return row;
    };
    async function befriend(actor, target) {
      await button(await findUser(actor, target), 'Adicionar').click();
      await target.page.getByRole('button', {name: /Solicitações \(1\)/}).click();
      await button(target.page, 'Aceitar').click();
      await button(nav(target), 'Amigos').click();
    }

    await befriend(ana, bia);
    await befriend(ana, caio);
    await button(nav(ana), 'Online').click();
    await ana.page.getByText('@' + bia.name + ' · Online', {exact: true}).waitFor();
    const friendRow = ana.page.locator('.vox-social-person').filter({hasText: '@' + bia.name}).last();
    await button(friendRow, 'Conversar').click();
    const history = user => user.page.getByRole('log', {name: 'Histórico da conversa'});
    await ana.page.getByRole('textbox', {name: 'Mensagem', exact: true}).fill('Olá, conversa privada');
    await button(ana.page, 'Enviar').click();
    await history(ana).getByText('Olá, conversa privada').waitFor();
    await bia.page.locator('#home[data-unread="1"]').waitFor();
    await nav(bia).getByRole('button', {name: new RegExp(ana.name)}).click();
    await history(bia).getByText('Olá, conversa privada').waitFor();
    await bia.page.locator('#home[data-unread=""]').waitFor();

    const image = await png('#2468ac');
    const uploadDialog = ana.page.getByRole('dialog', {name: 'Pré-visualização do anexo'});
    async function sendImage(count) {
      await uploadDialog.waitFor();
      await button(uploadDialog, 'Enviar imagem').click();
      await uploadDialog.waitFor({state: 'hidden'});
      await ana.page.waitForFunction(expected => document.querySelectorAll('.vox-image-thumb').length === expected, count);
    }
    await ana.page.locator('.vox-social-chat input[type=file]').setInputFiles({name: 'foto.png', mimeType: 'image/png', buffer: image});
    await sendImage(1);

    await ana.page.bringToFront();
    await ana.page.getByRole('textbox', {name: 'Mensagem', exact: true}).focus();
    await ana.page.evaluate(async bytes => {
      const blob = new Blob([Uint8Array.from(bytes)], {type: 'image/png'});
      await navigator.clipboard.write([new ClipboardItem({'image/png': blob})]);
    }, [...image]);
    await ana.page.keyboard.press('Control+v');
    await sendImage(2);

    const dropDir = await mkdtemp(join(tmpdir(), 'voxora-drop-'));
    const session = await ana.context.newCDPSession(ana.page);
    try {
      const file = join(dropDir, 'arraste.png');
      await writeFile(file, image);
      const target = await history(ana).boundingBox();
      assert.ok(target);
      const drag = {
        x: target.x + target.width / 2,
        y: target.y + target.height / 2,
        data: {items: [], files: [file], dragOperationsMask: 1},
      };
      for (const type of ['dragEnter', 'dragOver', 'drop']) {
        await session.send('Input.dispatchDragEvent', {type, ...drag});
      }
      await sendImage(3);
    } finally {
      await session.detach();
      await rm(dropDir, {recursive: true, force: true});
    }

    await button(history(ana), 'Ampliar imagem').first().click();
    const enlarged = ana.page.getByRole('dialog', {name: 'Imagem anexada'});
    const link = enlarged.getByRole('link', {name: 'Baixar imagem'});
    const imagePath = await link.getAttribute('href');
    assert.equal((await davi.context.request.get(origin + imagePath)).status(), 404);
    const downloading = ana.page.waitForEvent('download');
    await link.click();
    const download = await downloading;
    assert.match(download.suggestedFilename(), /\.png$/);
    assert.equal(await download.failure(), null);
    await ana.page.keyboard.press('Escape');
    await enlarged.waitFor({state: 'hidden'});

    await button(nav(bia), 'Amigos').click();
    const anaRow = bia.page.locator('.vox-social-person').filter({hasText: '@' + ana.name});
    await button(anaRow, 'Remover').click();
    await anaRow.waitFor({state: 'hidden'});
    await button(await findUser(bia, ana), 'Bloquear').click();
    await button(nav(bia), 'Bloqueados').click();
    await button(bia.page, 'Desbloquear').waitFor();
    assert.equal((await ana.context.request.get(origin + imagePath)).status(), 404);
    await button(bia.page, 'Desbloquear').click();
    await button(bia.page, 'Desbloquear').waitFor({state: 'hidden'});
    await button(nav(ana), 'Amigos').click();
    await befriend(bia, ana);

    await button(nav(ana), 'Novo grupo').click();
    await ana.page.getByLabel('Nome da conversa').fill('Grupo de teste');
    await ana.page.getByLabel(bia.name + ' (@' + bia.name + ')', {exact: true}).check();
    await ana.page.getByLabel(caio.name + ' (@' + caio.name + ')', {exact: true}).check();
    await button(ana.page.getByRole('dialog'), 'Criar').click();
    await ana.page.getByRole('heading', {name: 'Grupo de teste'}).waitFor();

    async function editArtwork(scope, label, color, actor = ana) {
      await button(scope, label).click();
      const dialog = actor.page.locator('dialog[open]');
      await dialog.getByLabel('Selecionar imagem').setInputFiles({name: 'arte.png', mimeType: 'image/png', buffer: await png(color)});
      const zoom = dialog.getByRole('slider', {name: 'Zoom'});
      await zoom.focus();
      await zoom.press('ArrowRight');
      await button(dialog, 'Salvar recorte').click();
      await dialog.waitFor({state: 'hidden'});
    }
    const groupArt = ana.page.locator('.vox-chat-artwork');
    for (const [slot, css] of [['ícone', '.vox-social-nav .vox-artwork-icon'], ['banner', '.vox-chat-artwork .vox-artwork-banner']]) {
      await editArtwork(groupArt, 'Adicionar ' + slot, '#55aabb');
      const art = ana.page.locator(css);
      await art.waitFor();
      const old = await art.getAttribute('src');
      await editArtwork(groupArt, 'Trocar ' + slot, '#ee7722');
      await ana.page.waitForFunction(({css, old}) => document.querySelector(css)?.getAttribute('src') !== old, {css, old});
      assert.equal((await ana.context.request.get(origin + old)).status(), 404);
      await button(groupArt, 'Remover ' + slot).click();
      await art.waitFor({state: 'hidden'});
    }

    await button(groupArt, 'Transferir propriedade').click();
    await ana.page.getByRole('combobox', {name: 'Integrante'}).selectOption(bia.id);
    await button(ana.page.getByRole('dialog'), 'Confirmar').click();
    await button(groupArt, 'Transferir propriedade').waitFor({state: 'hidden'});
    await button(nav(bia), 'Grupo de teste').click();
    await button(bia.page, 'Transferir propriedade').waitFor();

    for (const [width, height] of [[1440, 900], [820, 1180], [390, 844], [320, 640]]) {
      await bia.page.setViewportSize({width, height});
      const mobile = width <= 680;
      if (mobile) await bia.page.locator('#mobile-menu').click();
      await nav(bia).waitFor();
      if (mobile) await button(nav(bia), 'Grupo de teste').click();
      const composer = bia.page.getByRole('textbox', {name: 'Mensagem', exact: true});
      await composer.focus();
      assert.ok(await composer.evaluate(node => {
        const box = node.getBoundingClientRect();
        return box.width > 40 && box.left >= 0 && box.right <= innerWidth &&
          box.top >= 0 && box.bottom <= innerHeight && document.documentElement.scrollWidth === innerWidth;
      }), 'compositor dentro da tela em ' + width + '×' + height);
      await bia.page.locator('#members-toggle').click();
      await bia.page.locator('#members').waitFor({state: width <= 1100 ? 'visible' : 'hidden'});
      await bia.page.locator('#members-toggle').click();
      console.log('Interface validada em ' + width + '×' + height);
    }

    const server = await caio.context.request.post(origin + '/api/groups', {data: {name: 'Servidor de teste'}});
    assert.equal(server.status(), 200);
    await caio.page.reload();
    await caio.page.getByRole('button', {name: 'Servidor de teste', exact: true}).click();
    const serverArt = caio.page.locator('#server-artwork');
    await editArtwork(serverArt, 'Adicionar banner', '#773355', caio);
    await serverArt.locator('.vox-artwork-banner').waitFor();
    await editArtwork(serverArt, 'Trocar banner', '#335577', caio);
    await button(serverArt, 'Remover banner').click();
    await serverArt.locator('.vox-artwork-banner').waitFor({state: 'hidden'});
    await editArtwork(serverArt, 'Adicionar ícone', '#55aabb', caio);
    const serverIcon = caio.page.locator('#groups .vox-artwork-icon');
    await serverIcon.waitFor();
    await editArtwork(serverArt, 'Trocar ícone', '#558899', caio);
    await button(serverArt, 'Remover ícone').click();
    await serverIcon.waitFor({state: 'hidden'});

    for (const user of users) assert.deepEqual(user.errors, []);
    console.log('Fluxos sociais, mídia, autorização e personalização aprovados no Chromium.');
  } finally {
    await browser.close();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
