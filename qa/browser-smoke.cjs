const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const {trackPage,launchOptions}=require('./browser-runtime.cjs');
(async()=>{
 const browser=await chromium.launch({...launchOptions(),args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--disable-background-timer-throttling','--disable-renderer-backgrounding','--disable-backgrounding-occluded-windows']});
 try{
  const origin=process.env.VOXORA_TEST_ORIGIN;
  const manifest=await (await fetch(origin+'/manifest.webmanifest')).json();assert.equal(manifest.display,'standalone');assert.equal(manifest.icons.length,2);for(const icon of manifest.icons){const r=await fetch(origin+icon.src);assert.ok(r.ok);assert.equal(r.headers.get('content-type'),'image/png');}
  const a=await browser.newContext({bypassCSP:true,permissions:['microphone'],viewport:{width:1440,height:900}}),b=await browser.newContext({bypassCSP:true,permissions:['microphone'],viewport:{width:1440,height:900}});
  async function api(ctx,name,data){const r=await ctx.request.post(origin+'/api/'+name,{data});assert.ok(r.ok(),name+' '+r.status());return r.json();}
  await api(a,'register',{username:'test_sender',password:'test-only-1234'});
  await api(b,'register',{username:'test_viewer',password:'test-only-1234'});
  const g=(await api(a,'groups',{name:'Teste Voxora'})).state.groups[0];
  await api(b,'invite',{code:g.code});
  const voice=g.channels.find(c=>c.type==='voice');
  await Promise.all([a,b].map(context=>context.route('**/api/ice',route=>route.fulfill({json:{iceServers:[]}}))));
  const pa=trackPage(await a.newPage(),'sender'),pb=trackPage(await b.newPage(),'viewer');
  await pa.addInitScript(()=>{
   const gum=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
   Object.defineProperty(navigator.mediaDevices,'getUserMedia',{configurable:true,writable:true,value:async opts=>{if(!opts.audio||opts.video)return gum(opts);const ac=new AudioContext(),osc=ac.createOscillator(),gain=ac.createGain(),dest=ac.createMediaStreamDestination();osc.frequency.value=440;gain.gain.value=0;osc.connect(gain);gain.connect(dest);osc.start();await ac.resume();window.__speechGain=gain;window.__speechContext=ac;return dest.stream;}});
   Object.defineProperty(navigator.mediaDevices,'getDisplayMedia',{configurable:true,value:async()=>{
    const canvas=document.createElement('canvas');canvas.width=640;canvas.height=360;const ctx=canvas.getContext('2d');let frame=0;
    setInterval(()=>{ctx.fillStyle=frame++%2?'#095':'#159';ctx.fillRect(0,0,640,360);},50);
    const stream=canvas.captureStream(20);const ac=new AudioContext(),osc=ac.createOscillator(),dest=ac.createMediaStreamDestination();osc.frequency.value=440;osc.connect(dest);osc.start();await ac.resume();stream.addTrack(dest.stream.getAudioTracks()[0]);return stream;
   }});
  });
  for(const p of [pa,pb]){
   await p.goto(origin);
   await p.locator('#app').waitFor({state:'visible'});
   await p.locator('.group-button').first().click();
   await p.locator('#channels .channel').filter({hasText:voice.name}).click();
   await p.locator('#connection-dot.connected').waitFor({state:'attached'});
   await p.getByRole('button',{name:'Entrar na chamada',exact:true}).click();
   await p.locator('#call-dock').waitFor({state:'visible'});
  }
  const speaker=pb.locator('.person-card').filter({hasText:'test_sender'});await speaker.waitFor();await pa.evaluate(()=>{window.__speechGain.gain.value=.35;});await pa.waitForFunction(()=>lastLevel>.025&&[...document.querySelectorAll('.person-card')].some(n=>n.textContent.includes('test_sender')&&n.classList.contains('is-speaking')),null,{timeout:15000});try {
   await pb.waitForFunction(()=>[...document.querySelectorAll('.person-card')].some(n=>n.textContent.includes('test_sender')&&n.classList.contains('is-speaking')),null,{timeout:30000});
  } catch (error) {
   const stats = await pb.evaluate(async () => Promise.all([...peers.values()].map(async ({pc}) => ({
    connection: pc.connectionState,
    ice: pc.iceConnectionState,
    audio: [...(await pc.getStats()).values()]
      .filter(row => row.type === 'inbound-rtp' && (row.kind || row.mediaType) === 'audio')
      .map(({packetsReceived, audioLevel, totalAudioEnergy}) => ({packetsReceived, audioLevel, totalAudioEnergy})),
   })))).catch(() => []);
   console.error('Remote speaking indicator did not appear:', JSON.stringify(stats));
   throw error;
  }await pa.evaluate(()=>{window.__speechGain.gain.value=0;});await pb.waitForFunction(()=>[...document.querySelectorAll('.person-card')].some(n=>n.textContent.includes('test_sender')&&!n.classList.contains('is-speaking')),null,{timeout:10000});
  await pa.evaluate(()=>{window.__speechGain.gain.value=.35;});
  const remoteVoicePlaying=()=>{
   const entry=[...peers.values()][0]?.audioOutput[0];
   return entry?.a.readyState>=2&&!entry.a.paused&&!entry.a.muted;
  };
  await pb.waitForFunction(remoteVoicePlaying);
  await pb.evaluate(()=>remoteAudioContext.suspend());
  await pb.waitForFunction(remoteVoicePlaying);
  await pa.evaluate(()=>micContext.suspend());
  await pa.locator('.voice-hero h2').click();
  await pb.locator('.voice-hero h2').click();
  await pa.waitForFunction(()=>micContext.state==='running');
  await pb.waitForFunction(()=>remoteAudioContext.state==='running');
  await pa.evaluate(()=>{window.__speechGain.gain.value=.35;});
  await pb.waitForFunction(()=>[...document.querySelectorAll('.person-card')].some(node=>node.textContent.includes('test_sender')&&node.classList.contains('is-speaking')),null,{timeout:15000});
  await pa.evaluate(()=>{window.__speechGain.gain.value=0;});
  await pa.evaluate(()=>{const original=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);navigator.mediaDevices.getUserMedia=async opts=>{if(!opts.video)return original(opts);const canvas=document.createElement('canvas');canvas.width=320;canvas.height=180;const ctx=canvas.getContext('2d');let n=0;ctx.fillStyle='#669';ctx.fillRect(0,0,320,180);const stream=canvas.captureStream(15),track=stream.getVideoTracks()[0];const timer=setInterval(()=>{if(track.readyState==='ended'){clearInterval(timer);return;}ctx.fillStyle=n++%2?'#669':'#296';ctx.fillRect(0,0,320,180);},66);return stream;};});
  await pa.locator('#camera').click();await pb.getByRole('button',{name:'Ver câmera',exact:true}).waitFor();assert.equal(await pb.locator('.camera-video').count(),0);await pa.waitForFunction(()=>[...peers.values()][0]?.pc.getTransceivers()[3]?.sender.track===null);await pb.getByRole('button',{name:'Ver câmera',exact:true}).click();await pb.waitForFunction(()=>document.querySelector('.camera-video')?.videoWidth>0,null,{timeout:30000});await pb.getByRole('button',{name:'Ocultar câmera',exact:true}).click();await pa.waitForFunction(()=>[...peers.values()][0]?.pc.getTransceivers()[3]?.sender.track===null);await pa.locator('#camera').click();
  await pa.locator('#share').click();
  await pb.getByRole('button',{name:'Assistir transmissão',exact:true}).waitFor({timeout:20000});assert.equal(await pb.locator('.stream-card').count(),0);await pa.waitForFunction(()=>[...peers.values()][0]?.pc.getTransceivers()[1]?.sender.track===null);await pb.getByRole('button',{name:'Assistir transmissão',exact:true}).click();
  const card=pb.locator('.stream-card').first();
  await card.waitFor({timeout:20000});
  await pb.waitForFunction(()=>document.querySelector('.stream-card video')?.videoWidth>0,{},{timeout:30000});
  const hasColoredVideo=()=>{
   const video=document.querySelector('.stream-card video');
   if(!video||video.readyState<2||!video.videoWidth)return false;
   const canvas=document.createElement('canvas');canvas.width=8;canvas.height=8;
   const ctx=canvas.getContext('2d');ctx.drawImage(video,0,0,8,8);
   const pixel=ctx.getImageData(4,4,1,1).data;
   return pixel[1]>40||pixel[2]>40;
  };
  await pb.waitForFunction(hasColoredVideo);
  await pa.evaluate(async()=>{await [...peers.values()][0].pc.getTransceivers()[1].sender.replaceTrack(null);});
  await pb.waitForFunction(()=>[...peers.values()][0].screenAttempts>0,null,{timeout:18000});
  await pa.waitForFunction(()=>[...peers.values()][0].pc.getTransceivers()[1].sender.track===screen.getVideoTracks()[0]);
  await pb.waitForFunction(()=>[...peers.values()][0].screenRecoveryMessage==='');
  await pb.waitForFunction(hasColoredVideo);
  assert.equal(await card.getByRole('slider',{name:'Tamanho da tela da transmissão'}).count(),0);
  assert.ok(await card.locator('video').evaluate(v=>v.videoWidth>0));
  const play=card.getByRole('button',{name:'Pausar transmissão'});await play.click();assert.ok(await card.locator('video').evaluate(v=>v.paused));await card.getByRole('button',{name:'Reproduzir transmissão'}).click();await pb.waitForFunction(()=>!document.querySelector('.stream-card video').paused);
  const settings=card.getByRole('button',{name:'Configurações da transmissão'});await settings.click();
  const quality=card.getByRole('combobox',{name:'Qualidade da transmissão'}),fps=card.getByRole('combobox',{name:'Taxa de quadros da transmissão'});
  await quality.selectOption('144');await fps.selectOption('30');
  await pb.waitForFunction(()=>{const v=document.querySelector('.stream-card video');return v.videoHeight>0&&v.videoHeight<=144;},null,{timeout:30000});
  await quality.selectOption('2160');await fps.selectOption('144');
  await pb.waitForFunction(()=>document.querySelector('.stream-card video').videoHeight>=350,null,{timeout:30000});
  await pa.waitForFunction(()=>{const p=[...peers.values()][0],e=p?.pc.getTransceivers()[1]?.sender.getParameters().encodings[0];return p?.videoQuality==='2160'&&p.videoFps==='144'&&e?.scaleResolutionDownBy===1&&e.maxFramerate>0;});
  await settings.click();
  async function assertViewer(p){
   await p.locator('.stream-viewer video').waitFor({state:'visible'});
   await p.waitForFunction(()=>{const v=document.querySelector('.stream-viewer video');return v?.videoWidth>0;});
   assert.ok(await p.locator('.stream-viewer video').evaluate(v=>{const r=v.getBoundingClientRect();const at=document.elementFromPoint(innerWidth/2,innerHeight/2);return r.x===0&&r.y===0&&r.width>=innerWidth-2&&r.height>=innerHeight-2&&at===v&&document.getElementById('app').inert;}));
  }
  await card.getByRole('button',{name:'Tela cheia',exact:true}).click();
  await assertViewer(pb);
  const viewer=pb.locator('.stream-viewer');await viewer.getByRole('button',{name:'Configurações da transmissão'}).click();assert.equal(await viewer.getByRole('combobox',{name:'Qualidade da transmissão'}).inputValue(),'2160');assert.equal(await viewer.getByRole('combobox',{name:'Taxa de quadros da transmissão'}).inputValue(),'144');
  await viewer.getByRole('combobox',{name:'Qualidade da transmissão'}).selectOption('144');await pb.waitForFunction(()=>document.querySelector('.stream-viewer video').videoHeight>0&&document.querySelector('.stream-viewer video').videoHeight<=144,null,{timeout:30000});
  await pb.getByRole('button',{name:'Sair da tela cheia'}).click();
  await pb.waitForFunction(()=>!document.fullscreenElement&&!document.querySelector('.stream-viewer')&&!document.getElementById('app').inert);
  // A desktop bridge must not bypass the same browser fullscreen API.
  await pb.evaluate(()=>{window.__nativeCalls=[];window.voxoraFullscreen={set:value=>window.__nativeCalls.push(value)};});
  await card.getByRole('button',{name:'Tela cheia',exact:true}).click();
  await assertViewer(pb);
  await pb.waitForFunction(()=>document.fullscreenElement?.classList.contains('stream-viewer'));
  assert.deepEqual(await pb.evaluate(()=>window.__nativeCalls),[]);
  await pb.getByRole('button',{name:'Sair da tela cheia'}).click();
  await pb.waitForFunction(()=>!document.fullscreenElement&&!document.querySelector('.stream-viewer'));
  // Only a rejected standard API may activate the desktop bridge.
  await pb.evaluate(()=>{Element.prototype.requestFullscreen=()=>Promise.reject(new Error('disabled for test'));});
  await card.getByRole('button',{name:'Tela cheia',exact:true}).click();
  await assertViewer(pb);
  await pb.waitForFunction(()=>window.__nativeCalls[0]===true);
  await pb.keyboard.press('Escape');
  await pb.waitForFunction(()=>!document.querySelector('.stream-viewer'));
  assert.deepEqual(await pb.evaluate(()=>window.__nativeCalls),[true,false]);
  await pb.evaluate(()=>{delete window.voxoraFullscreen;});
  // Modern Electron hosts use exactly the same viewer with explicit native confirmation.
  await pb.evaluate(()=>{window.__nativeCalls=[];window.voxoraFullscreen={native:async value=>{window.__nativeCalls.push(value);return true;}};});
  await card.getByRole('button',{name:'Tela cheia',exact:true}).click();
  await assertViewer(pb);
  assert.deepEqual(await pb.evaluate(()=>window.__nativeCalls),[true]);
  await pb.getByRole('button',{name:'Sair da tela cheia'}).click();
  await pb.waitForFunction(()=>!document.querySelector('.stream-viewer'));
  assert.deepEqual(await pb.evaluate(()=>window.__nativeCalls),[true,false]);
  await pb.evaluate(()=>{delete window.voxoraFullscreen;});
  // The sender can expand their own live preview too.
  await pa.locator('.stream-card').first().getByRole('button',{name:'Tela cheia',exact:true}).click();
  await assertViewer(pa);
  await pa.getByRole('button',{name:'Sair da tela cheia'}).click();
  await pa.waitForFunction(()=>!document.querySelector('.stream-viewer'));
  assert.equal(await pb.locator('#connection-dot').isVisible(),false);
  assert.equal(await pb.locator('#rail-settings').count(),1);
  const volume=card.locator('.stream-volume-control input');
  await pb.waitForFunction(()=>{const p=[...peers.values()][0];return p?.audioOutput[1]?.a.srcObject.getAudioTracks().length>0;},{},{timeout:30000});
  await volume.fill('0');
  assert.equal(await card.locator('.stream-volume-control output').textContent(),'0%');
  await pb.waitForFunction(()=>{const p=[...peers.values()][0];const level=e=>e.gain?e.gain.gain.value:e.a.volume;return level(p.audioOutput[1])<.02&&level(p.audioOutput[0])>.98;});
  await volume.fill('75');
  await pb.waitForFunction(()=>{const p=[...peers.values()][0];const level=e=>e.gain?e.gain.gain.value:e.a.volume;return Math.abs(level(p.audioOutput[1])-.75)<.03&&level(p.audioOutput[0])>.98;});
  assert.equal(await pb.locator('.person-card .participant-volume, .profile-volume').count(),0);
  const person=pb.locator('.participant-profile').filter({hasText:'test_sender'}).first();
  await person.click({button:'right'});
  const menu=pb.locator('#user-context-menu');await menu.waitFor();
  await menu.getByRole('slider',{name:'Volume de test_sender'}).fill('25');
  await pb.keyboard.press('Escape');assert.equal(await menu.count(),0);
  await pb.waitForFunction(()=>{const p=[...peers.values()][0];const level=e=>e.gain?e.gain.gain.value:e.a.volume;return Math.abs(level(p.audioOutput[0])-.25)<.03&&Math.abs(level(p.audioOutput[1])-.75)<.03;});
  // Every existing listener receives one cue for the new participant, not for status updates.
  for(const p of [pa,pb])await p.evaluate(()=>{window.__joinCues=[];window.__joinOscillators=0;const play=playEffect;playEffect=(kind,delay)=>{if(kind==='participant-join')window.__joinCues.push(kind);return play(kind,delay);};const oscillator=micContext.createOscillator.bind(micContext);micContext.createOscillator=()=>{window.__joinOscillators++;return oscillator();};});
  const c=await browser.newContext({bypassCSP:true,permissions:['microphone'],viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  // Exercise the Web Audio fallback used when mobile browsers ignore element volume changes.
  await c.addInitScript(()=>{
   Object.defineProperty(HTMLMediaElement.prototype,'volume',{configurable:true,get:()=>1,set:()=>{}});
  });
  await api(c,'register',{username:'test_third',password:'test-only-1234'});
  await api(c,'invite',{code:g.code});
  await c.route('**/api/ice',route=>route.fulfill({json:{iceServers:[]}}));
  const pc=trackPage(await c.newPage(),'third participant');await pc.goto(origin);
  await pc.locator('#app').waitFor({state:'visible'});
  await pc.locator('.group-button').first().click();
  await pc.locator('#channels .channel').filter({hasText:voice.name}).click();
  await pc.locator('#connection-dot.connected').waitFor({state:'attached'});assert.ok(await pc.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await pc.evaluate(()=>{window.__notices=[];const orig=notifySound;notifySound=kind=>{window.__notices.push(kind);return orig(kind);};});
  await pa.waitForFunction(()=>group()?.members.some(m=>m.name==='test_third'&&m.online));
  await pa.evaluate(()=>inviteMemberToCall(group().members.find(m=>m.name==='test_third')));await pc.locator('#incoming-call').waitFor({state:'visible'});assert.ok(await pc.evaluate(()=>window.__notices.includes('ring')));
  await pc.locator('#accept-call').click();await pc.locator('#incoming-call').waitFor({state:'hidden'});
  await api(a,'message',{group:g.id,channel:g.channels.find(ch=>ch.type==='text').id,text:'Teste notificação'});await pc.waitForFunction(()=>window.__notices.includes('message'));
  for(const p of [pa,pb])await p.waitForFunction(()=>window.__joinCues.length===1&&window.__joinOscillators===3);
  await pc.waitForFunction(()=>[...peers.values()].some(p=>p.pc.connectionState==='connected'));
  assert.equal(await pc.locator('.stream-card').count(),0);
  await pa.waitForFunction(()=>[...peers.values()].filter(p=>p.pc.getTransceivers()[1]?.sender.track).length===1);
  await pc.getByRole('button',{name:'Assistir transmissão',exact:true}).click();
  await pa.waitForFunction(()=>[...peers.values()].filter(p=>p.pc.getTransceivers()[1]?.sender.track).length===2);
  await pc.waitForFunction(hasColoredVideo);
  const senderOutputs=({silent,voiceLevel,screenLevel})=>{
   const sender=voiceRoom()?.participants.find(member=>member.name==='test_sender');
   const outputs=peers.get(sender?.id)?.audioOutput;
   return outputs?.every(({a,gain},i)=>{
    if(!a.srcObject?.getAudioTracks().length||(!nativeAudioVolume&&!gain))return false;
    const level=i===0?voiceLevel:screenLevel;
    return gain?Math.abs(gain.gain.value-(silent?0:level))<.03:
     a.muted===silent&&Math.abs(a.volume-level)<.03;
   });
  };
  await pc.waitForFunction(senderOutputs,{silent:false,voiceLevel:1,screenLevel:1});
  assert.equal(await pc.evaluate(()=>nativeAudioVolume),false);
  const localMute=speaker.getByRole('button',{name:'Silenciar áudio de test_sender'});
  await localMute.click();
  assert.equal(await localMute.getAttribute('aria-pressed'),'true');
  await pb.waitForFunction(senderOutputs,{silent:true,voiceLevel:.25,screenLevel:.75});
  assert.equal(await pc.evaluate(senderOutputs,{silent:false,voiceLevel:1,screenLevel:1}),true);
  assert.equal(await pa.evaluate(()=>muted),false);
  await localMute.click();
  assert.equal(await localMute.getAttribute('aria-pressed'),'false');
  await pb.waitForFunction(senderOutputs,{silent:false,voiceLevel:.25,screenLevel:.75});
  const mobileMute=pc.locator('.person-card').filter({hasText:'test_sender'}).getByRole('button',{name:'Silenciar áudio de test_sender'});
  await mobileMute.click();
  await pc.waitForFunction(senderOutputs,{silent:true,voiceLevel:1,screenLevel:1});
  assert.equal(await pb.evaluate(senderOutputs,{silent:false,voiceLevel:.25,screenLevel:.75}),true);
  await mobileMute.click();
  await pc.waitForFunction(senderOutputs,{silent:false,voiceLevel:1,screenLevel:1});
  await pc.getByRole('button',{name:'Parar de assistir',exact:true}).click();
  await pa.waitForFunction(()=>[...peers.values()].filter(p=>p.pc.getTransceivers()[1]?.sender.track).length===1);
  assert.equal(await pc.locator('.stream-card').count(),0);
  await pc.getByRole('button',{name:'Assistir transmissão',exact:true}).click();
  await pc.waitForFunction(hasColoredVideo);
  await pc.getByRole('button',{name:'Parar de assistir',exact:true}).click();
  await pb.waitForFunction(hasColoredVideo);
  await pa.waitForFunction(()=>[...peers.values()].filter(p=>p.pc.getTransceivers()[2]?.sender.track).length===1);
  await pa.locator('#camera').click();
  await pb.getByRole('button',{name:'Ver câmera',exact:true}).click();
  await pb.waitForFunction(()=>document.querySelector('.camera-video')?.videoWidth>0);
  assert.deepEqual(await speaker.locator('.participant-media-badge').allTextContents(),['Microfone ligado','Câmera ligada','Transmitindo']);
  await pc.getByRole('button',{name:'Ver câmera',exact:true}).waitFor();
  assert.equal(await pc.locator('.camera-video').count(),0);
  await pa.waitForFunction(()=>[...peers.values()].filter(p=>p.pc.getTransceivers()[3]?.sender.track).length===1);
  await pc.getByRole('button',{name:'Ver câmera',exact:true}).click();
  await pc.waitForFunction(()=>document.querySelector('.camera-video')?.videoWidth>0);
  await pa.waitForFunction(()=>[...peers.values()].filter(p=>p.pc.getTransceivers()[3]?.sender.track).length===2);
  await pc.getByRole('button',{name:'Ocultar câmera',exact:true}).click();
  await pa.waitForFunction(()=>[...peers.values()].filter(p=>p.pc.getTransceivers()[3]?.sender.track).length===1);
  await pb.waitForFunction(()=>document.querySelector('.camera-video')?.videoWidth>0);
  await pa.locator('#camera').click();
  await pc.locator('#mute').click();
  for(const p of [pa,pb]){await p.waitForFunction(()=>voiceRoom().participants.some(x=>x.name==='test_third'&&x.muted));assert.equal(await p.evaluate(()=>window.__joinCues.length),1);}
  await pc.locator('#leave').click();
  for(const p of [pa,pb])await p.waitForFunction(()=>!voiceRoom().participants.some(x=>x.name==='test_third'));
  await pc.getByRole('button',{name:'Entrar na chamada',exact:true}).click();
  for(const p of [pa,pb])await p.waitForFunction(()=>window.__joinCues.length===2&&window.__joinOscillators===6);
  // Authorized listening must survive denied microphone permission.
  await pc.locator('#leave').click();
  await pc.evaluate(()=>{window.__originalGetUserMedia=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);Object.defineProperty(navigator.mediaDevices,'getUserMedia',{configurable:true,value:async()=>{throw new DOMException('Denied for regression test','NotAllowedError');}});});
  await pc.getByRole('button',{name:'Entrar na chamada',exact:true}).click();
  await pc.locator('#call-dock').waitFor({state:'visible'});
  await pc.waitForFunction(()=>voiceRoom()?.participants.some(x=>x.name==='test_third'&&x.muted));
  await pc.locator('#mute').click();
  assert.equal(await pc.evaluate(()=>muted),true);
  assert.equal(await pc.evaluate(()=>mic),null);
  await pa.waitForFunction(()=>voiceRoom()?.participants.some(x=>x.name==='test_third'&&x.muted));
  await pc.waitForFunction(()=>[...peers.values()].some(p=>p.pc.connectionState==='connected'),null,{timeout:30000});
  await pc.waitForFunction(()=>micRecovery===null);
  await pc.evaluate(()=>{window.__listenerVoice=voice;window.__listenerPeers=[...peers.values()].map(p=>p.pc);Object.defineProperty(navigator.mediaDevices,'getUserMedia',{configurable:true,value:window.__originalGetUserMedia});});
  await pc.locator('#mute').click();
  await pc.waitForFunction(()=>micRecovery===null&&!muted&&mic?.getAudioTracks().some(t=>t.readyState==='live')&&processedMic?.getAudioTracks().length);
  assert.equal(await pc.evaluate(()=>voice===window.__listenerVoice&&window.__listenerPeers.every(pc=>[...peers.values()].some(p=>p.pc===pc))),true,'Microphone recovery must preserve the existing room and peers');
  await pa.waitForFunction(()=>voiceRoom()?.participants.some(x=>x.name==='test_third'&&!x.muted));
  await pb.waitForFunction(()=>{const v=document.querySelector('.stream-card video');if(!v||v.readyState<2||!v.videoWidth)return false;const c=document.createElement('canvas');c.width=8;c.height=8;const ctx=c.getContext('2d');ctx.drawImage(v,0,0,8,8);return ctx.getImageData(0,0,8,8).data.some((n,i)=>i%4!==3&&n>32);},null,{timeout:30000});
  await b.setOffline(true);
  await pb.waitForFunction(()=>reconnecting&&!ready);
  await pa.waitForFunction(()=>!voiceRoom()?.participants.some(member=>member.name==='test_viewer'));
  await b.setOffline(false);
  await pb.waitForFunction(()=>ready&&!reconnecting&&voiceRoom()?.participants.some(member=>member.id===client));
  await pb.waitForFunction(hasColoredVideo);
  console.log('WebRTC viewer recovered the call and non-black video after reconnecting.');
  console.log('Call, screen sharing, independent volume, local mute, and participant entry audio passed.');
  await pc.locator('#leave').click();await pb.locator('#leave').click();await pa.locator('#leave').click();await pa.bringToFront();
  console.log('Real media quality measurements:',JSON.stringify(await pa.evaluate(require('./quality-media.cjs'))));
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
