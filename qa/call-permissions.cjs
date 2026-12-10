'use strict';
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { chromium } = require('playwright');
const { launchOptions } = require('./browser-runtime.cjs');

// Poll from Node because Playwright 1.51's in-page wait uses eval under CSP.
async function waitForState(page, predicate, description) {
 const deadline = performance.now() + 30_000;
 do {
  if (await page.evaluate(predicate)) return;
  await delay(50);
 } while (performance.now() < deadline);
 assert.fail('Timed out waiting for ' + description);
}

async function verify() {
 const origin = process.env.VOXORA_TEST_ORIGIN;
 assert.match(origin || '', /^http:\/\/127\.0\.0\.1:\d+$/);
 const browser = await chromium.launch({
  ...launchOptions(),
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
 });
 try {
  const context = await browser.newContext();
  await context.route(origin + '/api/ice', route => route.fulfill({json:{iceServers:[]}}));
  const registration = await context.request.post(origin + '/api/register', {
   data: { username: 'permissions_test', password: 'test-only-1234' },
  });
  assert.equal(registration.status(), 200);
  const response = await context.request.post(origin + '/api/groups', { data: { name: 'Permissões' } });
  assert.equal(response.status(), 200);
  const room = (await response.json()).state.groups[0].channels.find(channel => channel.type === 'voice');
  const page = await context.newPage();
  await page.addInitScript(() => {
   const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
   window.captureRequests = [];
   window.allowMicrophone = false;
   navigator.mediaDevices.getUserMedia = constraints => {
    window.captureRequests.push(constraints);
    if (constraints.audio && !window.allowMicrophone) {
     return Promise.reject(new DOMException('Permissão negada no teste', 'NotAllowedError'));
    }
    return original(constraints);
   };
  });
  await page.goto(origin);
  await page.locator('.group-button').first().click();
  await page.locator('#channels .channel').filter({ hasText: room.name }).click();
  await page.locator('#connection-dot.connected').waitFor({ state: 'attached' });
  const join = page.getByRole('button', { name: 'Entrar na chamada', exact: true });
  const mute = page.locator('#mute');
  const dock = page.locator('#call-dock');

  await page.getByRole('button', { name: 'Entrar só para ouvir', exact: true }).click();
  await dock.waitFor({ state: 'visible' });
  assert.equal(await page.evaluate(() => window.captureRequests.length), 0);
  await page.locator('#leave').click();
  await dock.waitFor({ state: 'hidden' });
  await join.click();
  await dock.waitFor({ state: 'visible' });
  await waitForState(page, () => muted && !mic && window.captureRequests.length === 1, 'listener state after microphone denial');

  const call = await page.evaluate(() => voice);
  await page.evaluate(() => { window.allowMicrophone = true; });
  await mute.click();
  await waitForState(page, () => micRecovery === null && !muted && mic?.active && micContext?.state === 'running', 'live microphone and running audio context');
  assert.deepEqual(await page.evaluate(() => voice), call);
  assert.equal(await page.evaluate(() => window.captureRequests.at(-1).audio.noiseSuppression), true);

  await page.locator('#profile-trigger').click({ button: 'right' });
  const pitchDialog = page.getByRole('dialog', { name: 'Alterar voz' });
  const pitch = pitchDialog.getByRole('slider', { name: 'Tonalidade da minha voz' });
  await pitch.press('Home');
  await pitchDialog.getByRole('button', { name: 'Salvar' }).click();
  await waitForState(page, () => pitchNode?.parameters.get('semitones').value === -6, 'applied pitch');

  await page.evaluate(() => {
   const track = mic.getAudioTracks()[0];
   track.stop();
   track.dispatchEvent(new Event('ended'));
  });
  await waitForState(page, () => !mic && muted && !processedMic, 'microphone disconnect cleanup');
  await mute.click();
  await waitForState(page, () => micRecovery === null && !muted && mic?.active, 'live microphone after reconnect');
  assert.deepEqual(await page.evaluate(() => voice), call);
  await waitForState(page, () => pitchNode?.parameters.get('semitones').value === -6, 'pitch retained after mic recovery');

  const beforeCamera = await page.evaluate(() => window.captureRequests.filter(request => request.video).length);
  assert.equal(beforeCamera, 0);
  await page.getByRole('button', { name: 'Ativar câmera', exact: true }).click();
  await waitForState(page, () => camera?.getVideoTracks()[0]?.readyState === 'live', 'live camera track');
  assert.equal(await page.evaluate(() => window.captureRequests.at(-1).audio), false);
  await page.getByRole('button', { name: 'Desligar câmera', exact: true }).click();
  await waitForState(page, () => camera === null, 'camera shutdown');

  console.log('Listener-only entry, denied permission, mic recovery, pitch and explicit camera capture passed.');
 } finally {
  await browser.close();
 }
}

verify().catch(error => {
 console.error(error);
 process.exitCode = 1;
});
