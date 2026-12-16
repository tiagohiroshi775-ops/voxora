'use strict';
const assert=require('node:assert/strict');
const {app,screen}=require('electron');
app.commandLine.appendSwitch('use-fake-device-for-media-stream');
app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
const {startDesktop}=require('../desktop/runtime.cjs');
const {version}=require('../desktop/package.json');
assert.equal(version,require('../package.json').version);
const origin=process.env.VOXORA_TEST_ORIGIN;
app.setPath('userData', process.env.VOXORA_TEST_PROFILE);
app.on('render-process-gone', (_event, _contents, details) => {
 console.error('Electron renderer exited:', details);
 app.exit(1);
});
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function waitFor(fn,timeout=12000,label='condition'){const end=Date.now()+timeout;while(Date.now()<end){if(await fn())return;await delay(100);}throw Error('Desktop parity timed out: '+label);}
(async()=>{
 const win=await startDesktop(origin);
 assert.ok(win&&!win.isDestroyed());
 const wc=win.webContents;
 assert.equal(wc.getURL(),origin+'/');
 const page=await wc.executeJavaScript(`({title:document.title,script:document.querySelector('script[src*="app.js"]')?.getAttribute('src'),style:document.querySelector('link[href*="style.css"]')?.getAttribute('href'),bridge:typeof window.voxoraFullscreen?.native,app:!!document.getElementById('app'),social:typeof socialInterface?.render, socialStyle:!!document.querySelector('link[href="/social-interface.css?v=${version}"]')?.sheet})`);
 assert.equal(page.script,'/app.js?v='+version);assert.equal(page.social,'function');assert.ok(page.socialStyle);assert.equal(page.style,'/style.css?v='+version);assert.equal(page.bridge,'function');assert.ok(page.app);
 win.focus();wc.focus();
 await waitFor(()=>win.isFocused()&&wc.isFocused(),12000,'window accepts pointer input');
 const normal=win.getBounds();
 const monitor=screen.getDisplayMatching(normal).bounds;
 // Use a real pointer event so the normal browser user-activation path is exercised.
 await wc.executeJavaScript(`(()=>{const canvas=document.createElement('canvas');canvas.width=640;canvas.height=360;const ctx=canvas.getContext('2d');ctx.fillStyle='#2070ad';ctx.fillRect(0,0,640,360);const card=document.createElement('div');card.className='stream-card';Object.assign(card.style,{position:'fixed',top:'20px',left:'20px',width:'240px',zIndex:'1000',animation:'none'});card.dataset.peer='desktop-test-peer';const video=document.createElement('video');video.muted=true;video.srcObject=canvas.captureStream(20);let frame=0;const draw=setInterval(()=>{ctx.fillStyle=frame++%2?'#2070ad':'#329f84';ctx.fillRect(0,0,640,360);},50);window.__stopPreview=()=>{clearInterval(draw);video.srcObject.getTracks().forEach(track=>track.stop());};const button=document.createElement('button');button.className='stream-fullscreen';button.textContent='Test fullscreen';Object.assign(button.style,{position:'absolute',top:'20px',left:'20px',width:'160px',height:'48px'});button.onclick=()=>toggleStreamFullscreen(card);card.append(video,button);document.body.append(card);window.__testCard=card;})()`);
 const point=await wc.executeJavaScript(`(()=>{const b=window.__testCard.querySelector('button'),r=b.getBoundingClientRect(),x=Math.round(r.x+r.width/2),y=Math.round(r.y+r.height/2);const hit=document.elementFromPoint(x,y);return {x,y,coveredBy:hit===b?null:(hit?.id||hit?.className||hit?.tagName||'outside viewport')};})()`);
 assert.equal(point.coveredBy,null,'Pointer target is covered by '+point.coveredBy);
 const {x,y}=point;
 wc.sendInputEvent({type:'mouseMove',x,y});
 wc.sendInputEvent({type:'mouseDown',x,y,button:'left',clickCount:1});
 wc.sendInputEvent({type:'mouseUp',x,y,button:'left',clickCount:1});
 await waitFor(async()=>wc.executeJavaScript(`(()=>{const v=document.querySelector('.stream-viewer video');if(!v)return false;const r=v.getBoundingClientRect();return r.x===0&&r.y===0&&r.width>=innerWidth-2&&r.height>=innerHeight-2;})()`),12000,'video fills renderer');
 try{await waitFor(()=>win.isFullScreen(),15000,'native fullscreen');}catch(e){console.error(JSON.stringify({bounds:win.getBounds(),monitor,visible:win.isVisible(),focused:win.isFocused(),dom:await wc.executeJavaScript('!!document.fullscreenElement')}));throw e;}
 await waitFor(()=>wc.executeJavaScript(`(()=>{const video=document.querySelector('.stream-viewer video');if(!video?.videoWidth||video.readyState<2)return false;const c=document.createElement('canvas');c.width=8;c.height=8;const ctx=c.getContext('2d');ctx.drawImage(video,0,0,8,8);return ctx.getImageData(4,4,1,1).data[1]>50;})()`),12000,'fullscreen video decodes a non-black frame');
 const bounds=win.getBounds();assert.ok(Math.abs(bounds.x-monitor.x)<=2&&Math.abs(bounds.y-monitor.y)<=2&&Math.abs(bounds.width-monitor.width)<=2&&Math.abs(bounds.height-monitor.height)<=2,'Native window must cover the monitor');
 const viewport=await wc.executeJavaScript('({w:innerWidth,h:innerHeight})');assert.ok(viewport.w>=monitor.width-2&&viewport.h>=monitor.height-2,'Video viewport must cover monitor too');
 await wc.executeJavaScript(`(()=>{const menu=document.querySelector('.stream-viewer .stream-player-more');if(!menu)throw Error('Missing quality menu');menu.click();const q=document.querySelector('.stream-viewer select[aria-label="Qualidade da transmissão"]'),f=document.querySelector('.stream-viewer select[aria-label="Taxa de quadros da transmissão"]');if(!q||!f||q.closest('.stream-quality').hidden||!Array.from(q.options).some(o=>o.value==='2160')||!Array.from(f.options).some(o=>o.value==='144'))throw Error('Missing 4K/144 FPS in fullscreen menu');})()`);
 await wc.executeJavaScript('closeStreamViewer(); window.__stopPreview()',true);
 await waitFor(async()=>!win.isFullScreen()&&await wc.executeJavaScript('!document.querySelector(".stream-viewer")'),12000,'restore window');
 console.log('Real Electron loaded the same web assets and entered/exited native fullscreen.');
 const cam=await wc.executeJavaScript(`(async()=>{const assert=(v,msg)=>{if(!v)throw Error(msg);},sleep=ms=>new Promise(r=>setTimeout(r,ms)),wait=async(fn,label)=>{const until=Date.now()+15000;while(Date.now()<until){if(await fn())return;await sleep(100);}throw Error(label);};const tx=new RTCPeerConnection(),rx=new RTCPeerConnection(),video=document.createElement('video');video.muted=true;video.autoplay=true;video.playsInline=true;try{camera=await navigator.mediaDevices.getUserMedia({video:true,audio:false});const track=camera.getVideoTracks()[0];assert(track.readyState==='live','webcam unavailable');tx.addTransceiver('audio',{direction:'sendrecv'});tx.addTransceiver('video',{direction:'sendrecv'});tx.addTransceiver('audio',{direction:'sendrecv'});tx.addTransceiver('video',{direction:'sendrecv'});rx.ontrack=e=>{if(rx.getTransceivers().indexOf(e.transceiver)===3){video.srcObject=new MediaStream([e.track]);video.play().catch(()=>{});}};const peer={pc:tx,wantCamera:false,wantScreen:false,videoQuality:'auto',videoFps:'auto'};await setTracks(peer);assert(tx.getTransceivers()[3].sender.track===null,'webcam sent before opt-in');await tx.setLocalDescription(await tx.createOffer());await wait(()=>tx.iceGatheringState==='complete','ICE tx');await rx.setRemoteDescription(tx.localDescription);await rx.setLocalDescription(await rx.createAnswer());await wait(()=>rx.iceGatheringState==='complete','ICE rx');await tx.setRemoteDescription(rx.localDescription);await wait(()=>tx.connectionState==='connected','connection');peer.wantCamera=true;await setTracks(peer);await wait(()=>video.videoWidth>0,'webcam did not decode');const dimensions=[video.videoWidth,video.videoHeight];peer.wantCamera=false;await setTracks(peer);assert(tx.getTransceivers()[3].sender.track===null,'webcam still sent after opt-out');return dimensions;}finally{camera?.getTracks().forEach(t=>t.stop());camera=null;tx.close();rx.close();video.srcObject=null;}})()`);
 console.log('Real Electron webcam decoded after opt-in:',JSON.stringify(cam));
 const verify=require('./quality-media.cjs');const measurements=await wc.executeJavaScript('('+verify.toString()+')()');console.log('Real Electron media quality measurements:',JSON.stringify(measurements));
 app.exit(0);
})().catch(e=>{console.error(e);app.exit(1);});
// Existing per-condition fullscreen deadlines remain unchanged; allow the added media tests to finish.
setTimeout(()=>app.exit(1),360000).unref();
