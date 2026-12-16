'use strict';

const assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const {chromium}=require('playwright');
const {launchOptions}=require('./browser-runtime.cjs');

async function until(page,predicate,description){
  const deadline=performance.now()+10_000;
  do {
    if(await page.evaluate(predicate))return;
    await delay(50);
  }while(performance.now()<deadline);
  assert.fail('Timed out: '+description);
}

async function main(){
  const origin=process.env.VOXORA_TEST_ORIGIN;
  assert.match(origin||'',/^http:\/\/127\.0\.0\.1:\d+$/);
  const browser=await chromium.launch(launchOptions());
  try {
    const desktop=await browser.newContext();
    const mobile=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
    for(const context of [desktop,mobile]){
      await context.route(origin+'/api/ice',route=>route.fulfill({json:{iceServers:[]}}));
    }
    const credentials={username:'handoff_browser',password:'test-only-handoff'};
    const registered=await desktop.request.post(origin+'/api/register',{data:credentials});
    const loggedIn=await mobile.request.post(origin+'/api/login',{data:credentials});
    assert.equal(registered.status(),200);
    assert.equal(loggedIn.status(),200);
    const created=await desktop.request.post(origin+'/api/groups',{data:{name:'Troca de dispositivo'}});
    assert.equal(created.status(),200);
    const [roomA,roomB]=(await created.json()).state.groups[0].channels.filter(c=>c.type==='voice');

    async function open(context,room){
      const page=await context.newPage();
      await page.goto(origin);
      await page.locator('.group-button').first().click();
      await page.locator('#channels .channel').filter({hasText:room.name}).click();
      await page.locator('#connection-dot.connected').waitFor({state:'attached'});
      return page;
    }
    async function enter(page){
      await page.getByRole('button',{name:'Entrar só para ouvir',exact:true}).click();
      await until(page,()=>Boolean(voice)&&!joining,'entrada confirmada');
    }
    async function displaced(page){
      await until(page,()=>!voice&&!reconnecting,'encerramento da chamada substituída');
      await page.locator('#toast').filter({hasText:/transferida para outro dispositivo/}).waitFor();
    }
    const pc=await open(desktop,roomA);
    const phone=await open(mobile,roomB);
    await enter(pc);
    await enter(phone);
    await displaced(pc);

    await enter(pc);
    await displaced(phone);
    await desktop.setOffline(true);
    await until(pc,()=>Boolean(voice)&&reconnecting,'interrupção do computador');
    await enter(phone);
    await desktop.setOffline(false);
    await pc.locator('#connection-dot.connected').waitFor({state:'attached'});
    await displaced(pc);
    const state=await mobile.request.get(origin+'/api/state');
    assert.equal(state.status(),200);
    const rooms=(await state.json()).groups[0].channels.filter(c=>c.type==='voice');
    assert.equal(rooms.find(c=>c.id===roomA.id).participants.length,0);
    assert.equal(rooms.find(c=>c.id===roomB.id).participants.length,1);
    console.log('Call handoff: mobile wins, desktop sees the reason and a displaced offline call cannot reconnect.');
  } finally {
    await browser.close();
  }
}

main().catch(error=>{console.error(error);process.exitCode=1;});
