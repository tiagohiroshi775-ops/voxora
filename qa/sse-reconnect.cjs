'use strict';

const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {chromium} = require('playwright');
const {isolated} = require('./isolated.cjs');

async function run() {
  const sandbox = await isolated({users:[], groups:[], sessions:{}});
  let browser;
  const openStreams = [];
  try {
    const {base} = await sandbox.start();
    browser = await chromium.launch({executablePath:process.env.VOXORA_TEST_CHROMIUM || undefined});
    const context = await browser.newContext();
    const created = await context.request.post(base + '/api/register', {
      data:{username:'sse_reconnect_qa', password:'local-test-password'},
    });
    assert.equal(created.status(), 200);
    const cookies = await context.cookies(base);
    const token = cookies.find(cookie => cookie.name === 'voxora').value;
    const headers = {Cookie:'voxora=' + token};
    for (let i = 0; i < 12; i++) {
      const controller = new AbortController();
      openStreams.push(controller);
      const response = await fetch(base + '/api/events?client=' + randomUUID(), {
        headers, signal:controller.signal,
      });
      assert.equal(response.status, 200);
    }

    const page = await context.newPage();
    const refused = page.waitForResponse(response =>
      response.url().startsWith(base + '/api/events?') && response.status() === 429);
    await page.goto(base);
    await refused;
    await page.locator('#app').waitFor({state:'visible'});
    openStreams.pop().abort();
    await page.locator('#connection-dot.connected').waitFor({state:'attached'});

    const unauthorized = page.waitForResponse(response =>
      response.url().startsWith(base + '/api/events?') && response.status() === 401);
    const revoked = await fetch(base + '/api/logout', {method:'POST', headers:{...headers,
      'Content-Type':'application/json', Origin:base}, body:'{}'});
    assert.equal(revoked.status, 200);
    await revoked.arrayBuffer();
    await unauthorized;
    await page.locator('#auth').waitFor({state:'visible'});
    console.log('SSE: recovered after a real connection limit and returned to login after revocation.');
  } finally {
    for (const controller of openStreams) controller.abort();
    try {
      await browser?.close();
    } finally {
      await sandbox.close();
    }
  }
}

run().catch(error => { console.error(error.message); process.exitCode = 1; });
