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
 voxoraShare.stop();
 await new Promise(r=>setTimeout(r,80));
 input.getTracks().forEach(t=>t.stop());remote.close();
 return {size,stopped,closed};
 });
 console.log(result);
 assert.ok(result.size[0]>0&&result.stopped&&result.closed);
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
