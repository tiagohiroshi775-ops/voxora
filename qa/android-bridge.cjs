'use strict';
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
(async()=>{
 const browser=await chromium.launch({args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']});
 try{
 const page=await browser.newPage({viewport:{width:390,height:800},serviceWorkers:'block'});
 await page.route('**/*',route=>{
  const file=new URL(route.request().url()).pathname;
  if(file==='/')return route.fulfill({path:path.resolve('public/index.html')});
  if(/^\/[a-z.-]+\.(js|css)$/.test(file))return route.fulfill({path:path.resolve('public'+file)});
  return route.fulfill({status:401,json:{error:'test'}});
 });
 await page.goto('https://localhost/');
 await page.evaluate(()=>{
  $('app').hidden=false;
  $('auth').hidden=true;
  state={me:{id:'me',name:'Test'},groups:[]};
  api=async()=>({relationships:[{user:{name:'Nome longo de teste',username:'teste',id:'friend'},status:'accepted'}],blocks:[],conversations:[]});
  socialInterface.refreshSoon();
  $('call-dock').hidden=false;
  $('dock-title').textContent='Cinema';
  $('dock-sub').textContent='Voz conectada';
  updateCallIcons();
 });
 await page.waitForSelector('.friend-chat');
 for(const [width,height] of [[320,568],[360,335],[412,850],[680,720],[740,320],[844,390],[390,790]]){
  await page.setViewportSize({width,height});
  const fits=await page.evaluate(()=>{
   const rects=[...document.querySelectorAll('#call-dock .control')].map(n=>n.getBoundingClientRect());
   return rects.length===6&&rects.every((r,i)=>r.width>=44&&r.height>=44&&r.top===rects[0].top&&
    r.bottom<=innerHeight&&r.right<=innerWidth&&(!i||r.left>=rects[i-1].right+4))&&
    $('content').scrollWidth<=$('content').clientWidth;
  });
  assert.ok(fits,'Mobile layout at '+width+'x'+height);
 }
 const touch=await page.context().newCDPSession(page);
 await touch.send('Emulation.setTouchEmulationEnabled',{enabled:true});
 for(const [dx,dy,open] of [[5,120,false],[35,2,false],[150,2,true],[-150,2,false]]){
  for(let i=0;i<=5;i++)await touch.send('Input.dispatchTouchEvent',{
   type:i?'touchMove':'touchStart',touchPoints:[{x:190+dx*i/5,y:300+dy*i/5}]
  });
  await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  await page.waitForTimeout(460);
  assert.equal(await page.evaluate(()=>$('app').classList.contains('show-sidebar')),open);
  assert.equal(await page.locator('#sidebar').isVisible(),open);
  assert.equal(await page.locator('#content').isVisible(),!open);
  assert.equal((await page.locator('#content').boundingBox()).width,390);
  assert.ok(await page.locator('#leave').isVisible());
 }
 await touch.send('Emulation.setTouchEmulationEnabled',{enabled:false});
 await page.locator('.friend-more').click();
 await page.waitForSelector('.user-profile-action');
 const actions=await page.locator('#user-profile-card').innerText();
 assert.ok(actions.includes('Remover amigo')&&actions.includes('Bloquear usuário'));
 await page.locator('.user-profile-close').click();
 await page.evaluate(()=>{
  voice={call:'test'};
  Object.defineProperty(navigator.mediaDevices,'getDisplayMedia',{value:undefined,configurable:true});
  document.querySelector('#share').click();
 });
 for(const [pos,label] of ['PS Remote Play','Xbox Remote Play'].entries()){
  await page.locator('#modal summary').nth(pos).click();
  assert.ok((await page.locator('#modal').innerText()).includes(label));
 }
 assert.ok(await page.locator('#modal').evaluate(m=>m.scrollWidth<=m.clientWidth));
 await page.locator('#modal-cancel').click();
 const result=await page.evaluate(async()=>{
 const channel=new MessageChannel(),remote=new RTCPeerConnection({iceServers:[]});
 const input=await navigator.mediaDevices.getUserMedia({video:true});
 remote.addTrack(input.getVideoTracks()[0],input);
 let stopped=false,closed=false;
 channel.port1.onmessage=async e=>{
  const msg=JSON.parse(e.data);
  if(msg.type==='request'){
   await remote.setLocalDescription(await remote.createOffer());
   if(remote.iceGatheringState!=='complete')await new Promise(r=>remote.onicegatheringstatechange=()=>{if(remote.iceGatheringState==='complete')r()});
   channel.port1.postMessage(JSON.stringify({type:'offer',sdp:remote.localDescription.sdp,id:msg.id}));
  }else if(msg.type==='answer')await remote.setRemoteDescription({type:'answer',sdp:msg.sdp});
  else if(msg.type==='stop')stopped=true;
 };
 window.postMessage('voxora.android.capture.v1',location.origin,[channel.port2]);
 await new Promise(r=>setTimeout(r,60));
 const stream=await Promise.race([voxoraShare.mobile(()=>closed=true),new Promise((_,reject)=>setTimeout(()=>reject(Error('timeout')),15000))]);
 const v=document.createElement('video');v.muted=true;v.srcObject=stream;
 await v.play();
 const size=[v.videoWidth,v.videoHeight];
 // Forward the decoded track to a second, independent spectator.
 const tx=new RTCPeerConnection({iceServers:[]}),rx=new RTCPeerConnection({iceServers:[]});
 const viewer=document.createElement('video');viewer.muted=true;
 const received=new Promise((resolve,reject)=>{
  rx.ontrack=async e=>{
   viewer.srcObject=new MediaStream([e.track]);
   try{await viewer.play();resolve([viewer.videoWidth,viewer.videoHeight]);}catch(err){reject(err)}
  };
 });
 tx.addTrack(stream.getVideoTracks()[0],stream);
 for(const [source,target] of [[tx,rx],[rx,tx]]){
  await source.setLocalDescription();
  if(source.iceGatheringState!=='complete')await new Promise(r=>source.onicegatheringstatechange=()=>{if(source.iceGatheringState==='complete')r()});
  await target.setRemoteDescription(source.localDescription);
 }
 const spectator=await Promise.race([received,new Promise((_,reject)=>setTimeout(()=>reject(Error('spectator timeout')),15000))]);
 tx.close();rx.close();
 voxoraShare.stop();
 await new Promise(r=>setTimeout(r,80));
 input.getTracks().forEach(t=>t.stop());remote.close();
 return {size,spectator,stopped,closed};
 });
 console.log(result);
 assert.ok(result.spectator.every(n=>n>0)&&result.size[0]>0&&result.stopped&&result.closed);
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
