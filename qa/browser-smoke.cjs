const {chromium}=require('playwright');
const assert=require('node:assert/strict');
(async()=>{
 const browser=await chromium.launch({args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--autoplay-policy=no-user-gesture-required']});
 try{
  const origin='http://127.0.0.1:3000';
  const a=await browser.newContext({bypassCSP:true,permissions:['microphone'],viewport:{width:1440,height:900}}),b=await browser.newContext({bypassCSP:true,permissions:['microphone'],viewport:{width:1440,height:900}});
  async function api(ctx,name,data){const r=await ctx.request.post(origin+'/api/'+name,{data});assert.ok(r.ok(),name+' '+r.status());return r.json();}
  await api(a,'register',{username:'test_sender',password:'test-only-1234'});
  await api(b,'register',{username:'test_viewer',password:'test-only-1234'});
  const g=(await api(a,'groups',{name:'Teste Voxora'})).state.groups[0];
  await api(b,'invite',{code:g.code});
  const voice=g.channels.find(c=>c.type==='voice');
  const pa=await a.newPage(),pb=await b.newPage();
  await pa.addInitScript(()=>{
   Object.defineProperty(navigator.mediaDevices,'getDisplayMedia',{configurable:true,value:async()=>{
    const canvas=document.createElement('canvas');canvas.width=640;canvas.height=360;const ctx=canvas.getContext('2d');let frame=0;
    setInterval(()=>{ctx.fillStyle=frame++%2?'#095':'#159';ctx.fillRect(0,0,640,360);},50);
    return canvas.captureStream(20);
   }});
  });
  for(const p of [pa,pb]){
   await p.goto(origin);
   await p.locator('#app').waitFor({state:'visible'});
   await p.locator('.group-button').first().click();
   await p.locator('#channels .channel').filter({hasText:voice.name}).click();
   await p.locator('#connection-dot.connected').waitFor();
   await p.getByRole('button',{name:'Entrar na chamada',exact:true}).click();
   await p.locator('#call-dock').waitFor({state:'visible'});
  }
  await pa.locator('#share').click();
  const card=pb.locator('.stream-card').first();
  await card.waitFor({timeout:20000});
  await pb.waitForFunction(()=>document.querySelector('.stream-card video')?.videoWidth>0,{},{timeout:30000});
  const control=card.getByRole('slider',{name:'Tamanho da tela da transmissão'});
  const before=(await card.boundingBox()).width;
  const senderBefore=(await pa.locator('.stream-card').first().boundingBox()).width;
  await control.fill('40');
  assert.equal(await card.locator('.stream-size-control output').textContent(),'40%');
  const small=(await card.boundingBox()).width;
  assert.ok(small<before*.85,'viewer card must shrink');
  assert.ok(Math.abs((await pa.locator('.stream-card').first().boundingBox()).width-senderBefore)<2,'sender size must not change');
  await control.fill('100');
  assert.ok((await card.boundingBox()).width>small);
  assert.ok(await card.locator('video').evaluate(v=>v.videoWidth>0&&v.controls));
  console.log('Two-user call, simulated screen sharing and independent resizing passed.');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
