'use strict';
const $=id=>document.getElementById(id);const el=(tag,cls,txt)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(txt!==undefined)e.textContent=txt;return e;};const button=(cls,txt,fn,title)=>{const e=el('button',cls,txt);e.type='button';e.onclick=fn;if(title)e.title=title;return e;};
const newConnectionId=()=>crypto.randomUUID?.()||Array.from(crypto.getRandomValues(new Uint8Array(16)),x=>x.toString(16).padStart(2,'0')).join('');
let state=null,gid=null,cid=null,voice=null,es=null,ready=false,client=newConnectionId(),mic=null,screen=null,muted=false,deaf=false,register=false,ice={iceServers:[]},joining=false,toastTimer,modalAction;const peers=new Map(),remote=new Map();

const qualityProfiles={auto:[1080,60,4000000],144:[144,24,160000],240:[240,24,300000],360:[360,30,650000],480:[480,30,1100000],720:[720,60,2500000],1080:[1080,60,5000000],1440:[1440,60,8500000],2160:[2160,30,14000000]};
let camera=null,cameraPending=false,screenPending=false,micRecovery=null,remoteAudioContext=null;
const watchedScreen=new Set(),watchedCamera=new Set(),speakingPeers=new Set();
const watchQuality=new Map(),watchFps=new Map(),qualityFeedback=new Map(),personVolumes=new Map(),actualFps=new Map();
const fpsOptions=['auto','30','60','90','120','144'];
let iceConfigRequest;
let reconnecting=false,reconnectEpoch=0,reconnectTimer=null,resumeInFlight=null,leaveInFlight=null;
let lastCall=null;
let eventRetryTimer=null,eventRetryDelay=1000;
let effectContext;
function playEffect(kind,delay=0){
 if(localStorage.getItem('voxora-effects')==='off')return;
 try{
  const Audio=window.AudioContext||window.webkitAudioContext;if(!Audio)return;
  const ctx=kind==='participant-join'&&micContext&&micContext.state!=='closed'?micContext:(effectContext=effectContext||new Audio());
  ctx.resume().then(()=>{
   const notes={mute:[660,440],unmute:[440,660],join:[440,660,880],'participant-join':[523.25,659.25,783.99],leave:[660,440,330],share:[520,780],stop:[780,520],deaf:[550,330],hear:[330,550]}[kind]||[440];
   const now=ctx.currentTime+Math.max(0,delay);
   notes.forEach((hz,i)=>{const osc=ctx.createOscillator(),gain=ctx.createGain(),t=now+i*.075;osc.type='sine';osc.frequency.value=hz;gain.gain.setValueAtTime(.0001,t);gain.gain.exponentialRampToValueAtTime(.055,t+.012);gain.gain.exponentialRampToValueAtTime(.0001,t+.085);osc.connect(gain);gain.connect(ctx.destination);osc.start(t);osc.stop(t+.09);});
  }).catch(()=>{});
 }catch{}
}
function volumeKey(id,userId){return state?.me?.id+':'+(userId||voiceRoom()?.participants.find(x=>x.id===id)?.user||id);}
function userVolume(id,userId){return Math.max(0,Math.min(100,personVolumes.get(volumeKey(id,userId))??100));}
const locallyMutedParticipants=new Set();
// Use a Web Audio gain when the browser exposes a read-only element volume.
const nativeAudioVolume=(()=>{
 const audio=el('audio');
 try{audio.volume=.5;return audio.volume===.5;}catch{return false;}
})();
function applyRemoteVolume(p,id){
 const key=volumeKey(id);
 for(const [index,{a,gain}] of p.audioOutput.entries()){
  const isStream=index===1;
  const silent=deaf||reconnecting||locallyMutedParticipants.has(key)||(isStream&&!watchedScreen.has(id));
  const level=(isStream?(streamVolumes.get(key)??100):userVolume(id))/100;
  if(gain){
   a.muted=true;
   gain.gain.setTargetAtTime(silent?0:level,gain.context.currentTime,.025);
  }else{
   a.muted=silent;
   if(nativeAudioVolume)a.volume=level;
  }
 }
}
function playRemoteAudio(entry){
 if(!entry.a.srcObject?.getAudioTracks().length)return;
 entry.a.play().catch(error=>{
  if(error.name==='NotAllowedError'&&!entry.blocked&&voice){
   entry.blocked=true;
   toast('Clique na chamada para liberar o áudio remoto.',true);
  }
 });
}
function openCallAudioContext(){
 const Audio=window.AudioContext||window.webkitAudioContext;
 if(!Audio)return null;
 try{
  const context=new Audio();
  context.resume().catch(()=>{});
  return context;
 }catch(error){console.warn('Contexto de áudio indisponível',error);return null;}
}
function unlockCallAudio(){
 for(const context of [micContext,remoteAudioContext]){
  if(context?.state==='suspended'||context?.state==='interrupted')context.resume().catch(()=>{});
 }
 for(const p of peers.values())for(const entry of p.audioOutput){
  entry.blocked=false;
  playRemoteAudio(entry);
 }
}
for(const event of ['click','keydown'])document.addEventListener(event,event=>{
 if(event.isTrusted&&voice)unlockCallAudio();
},true);
function addVolumeControl(card,p,userId=p.user){
 const key=volumeKey(p.id,userId),wrap=el('label','participant-volume'),label=el('span','','Volume na chamada'),out=el('output','',userVolume(p.id,userId)+'%'),slider=el('input');
 wrap.dataset.volumeKey=key;slider.type='range';slider.min='0';slider.max='100';slider.step='1';slider.value=String(userVolume(p.id,userId));slider.setAttribute('aria-label','Volume de '+p.name);
 slider.oninput=()=>{const value=Number(slider.value);personVolumes.set(key,value);for(const node of document.querySelectorAll('.participant-volume'))if(node.dataset.volumeKey===key){node.querySelector('input').value=String(value);node.querySelector('output').textContent=value+'%';}for(const [id,peer] of peers)if(volumeKey(id)===key)applyRemoteVolume(peer,id);};
 wrap.append(label,slider,out);card.append(wrap);
}
function paintParticipantMute(control){
 const silent=locallyMutedParticipants.has(control.dataset.volumeKey);
 control.setAttribute('aria-pressed',String(silent));
 control.title=silent?'Silenciado neste dispositivo · voltar a ouvir':control.getAttribute('aria-label');
 control.replaceChildren(iconSvg(silent?'volumeOff':'volume'));
 if(!control.classList.contains('icon-only'))control.append(el('span','',silent?'Voltar a ouvir':'Silenciar localmente'));
}
function participantMuteControl(p,userId=p.user,iconOnly=false){
 const key=volumeKey(p.id,userId);
 const control=button('secondary participant-local-mute'+(iconOnly?' icon-only':''),'',()=>{
  if(locallyMutedParticipants.has(key))locallyMutedParticipants.delete(key);
  else locallyMutedParticipants.add(key);
  for(const [id,peer] of peers)if(volumeKey(id)===key)applyRemoteVolume(peer,id);
  for(const item of document.querySelectorAll('.participant-local-mute')){
   if(item.dataset.volumeKey===key)paintParticipantMute(item);
  }
 });
 control.dataset.volumeKey=key;
 control.setAttribute('aria-label','Silenciar áudio de '+p.name);
 paintParticipantMute(control);
 return control;
}
function addParticipantAudioControls(host,p,userId=p.user){
 const controls=el('div','participant-audio-controls');
 addVolumeControl(controls,p,userId);
 controls.append(participantMuteControl(p,userId));
 host.append(controls);
}
function disconnectRemoteAudio(entry){
 entry.source?.disconnect();
 entry.speechAnalyser?.disconnect();
 entry.gain?.disconnect();
 entry.source=entry.speechAnalyser=entry.gain=null;
}
const captureSessions=new WeakMap();
function streamMode(){
 const mode=localStorage.getItem('voxora-stream-mode');
 return ['quality','gamer'].includes(mode)?mode:'auto';
}
function streamSettings(parent){
 const label=el('label','','Modo de transmissão'),select=el('select');
 for(const [value,title] of [['auto','Automático · FPS conforme espectadores'],['gamer','Gamer · até 720p60'],['quality','Qualidade · até 4K e 144 FPS']]){
  select.add(new Option(title,value));
 }
 select.value=streamMode();
 select.onchange=()=>{
  localStorage.setItem('voxora-stream-mode',select.value);
  toast('Modo salvo para a próxima transmissão.');
 };
 label.append(select);
 parent.append(label,el('p','settings-note','O modo define o limite da próxima captura. O desempenho depende da tela, do computador e da rede.'));
}
async function tuneCapture(){
 const track=screen?.getVideoTracks()[0],session=captureSessions.get(track);
 if(session?.mode!=='auto'||session.busy||track.readyState!=='live')return;
 const rate=window.voxoraStreamPerformance.audienceRate(peers.values(),qualityProfiles);
 if(rate===session.rate||performance.now()<session.retryAfter)return;
 session.busy=true;
 try{
  await track.applyConstraints({...track.getConstraints(),frameRate:{ideal:rate,max:rate}});
  session.rate=rate;
 }catch{session.retryAfter=performance.now()+30000;}
 finally{session.busy=false;}
}
async function applyVideoQuality(p){
 const sender=p.pc.getTransceivers()[1]?.sender,track=sender?.track;
 if(!track)return false;
 const [height,baseFps,baseBitrate]=qualityProfiles[p.videoQuality==='auto'?(p.adaptiveQuality||'auto'):p.videoQuality];
 const dimensions=track.getSettings();
 const requested=p.videoFps&&p.videoFps!=='auto'?Number(p.videoFps):baseFps;
 // An explicit limit is a ceiling, not a promise of capture speed. Do not permanently clamp it to a transient source rate.
 const gamer=captureSessions.get(track)?.mode==='gamer';
 const fps=gamer?Math.min(60,requested):requested;
 const bitrate=Math.min(gamer?2500000:45000000,Math.round(baseBitrate*Math.max(1,fps/baseFps)));
 if(!dimensions.height||!dimensions.width)return false;
 const params=sender.getParameters();if(!params.encodings?.length)return false;
 const scale=Math.max(1,dimensions.height/height,dimensions.width/(height*16/9));
 for(const encoding of params.encodings){encoding.scaleResolutionDownBy=scale;encoding.maxFramerate=fps;encoding.maxBitrate=bitrate;}
 params.degradationPreference=gamer?'maintain-framerate':p.videoQuality==='auto'?'balanced':'maintain-resolution';
 try{await sender.setParameters(params);return true;}catch{
  try{const fallback=sender.getParameters();if(!fallback.encodings?.length)return false;for(const encoding of fallback.encodings){encoding.scaleResolutionDownBy=scale;encoding.maxFramerate=fps;encoding.maxBitrate=bitrate;}await sender.setParameters(fallback);return true;}catch(e){console.warn('Qualidade WebRTC',e);return false;}
 }
}
function reportQuality(id,video,card){
 const info=card.querySelector('.stream-quality-info');if(!info)return;
 const dimensions=video.videoHeight?video.videoWidth+' × '+video.videoHeight+' · ':'';
 const measured=actualFps.get(id);const kbps=peers.get(id)?.receivedKbps;const codec=peers.get(id)?.receivedCodec;const diagnostics=peers.get(id)?.receiveDiagnostics;const requestedQuality=watchQuality.get(id)||'auto',requestedFps=watchFps.get(id)||'auto';info.textContent='Solicitado: '+(requestedQuality==='auto'?'automático':requestedQuality+'p')+' / '+(requestedFps==='auto'?'FPS auto':requestedFps+' FPS')+' · Recebido: '+(dimensions||'resolução pendente · ')+(codec?codec+' · ':'')+(Number.isFinite(kbps)?Math.round(kbps)+' kb/s · ':'')+(Number.isFinite(measured)?Math.round(measured)+' FPS decodificados · ':'FPS medindo · ')+(Number.isFinite(diagnostics?.presentedFps)?Math.round(diagnostics.presentedFps)+' FPS exibidos · ':'')+(Number.isFinite(diagnostics?.jitterMs)?Math.round(diagnostics.jitterMs)+' ms de jitter · ':'')+(Number.isFinite(diagnostics?.dropped)?diagnostics.dropped+' quadros descartados na amostra · ':'')+(Number.isFinite(diagnostics?.freezes)?diagnostics.freezes+' congelamentos na amostra · ':'')+(qualityFeedback.get(id)||'Automático; depende da rede');
}
async function requestVideoSettings(id){
 qualityFeedback.set(id,'Aguardando transmissor…');refreshQualityInfo(id);
 try{await sendSignal(id,{videoQuality:watchQuality.get(id)||'auto',videoFps:watchFps.get(id)||'auto'});}
 catch{qualityFeedback.set(id,'Não foi possível solicitar qualidade');refreshQualityInfo(id);}
}
const streamVolumes=new Map();

function addStreamVolumeControl(header,p){
 const key=volumeKey(p.id,p.user),wrap=el('label','stream-volume-control'),label=el('span','','Volume da transmissão'),slider=el('input'),out=el('output');
 slider.type='range';slider.min='0';slider.max='100';slider.step='1';slider.value=String(streamVolumes.get(key)??100);slider.setAttribute('aria-label','Volume da transmissão de '+p.name);
 const apply=()=>{const value=Number(slider.value);streamVolumes.set(key,value);out.textContent=value+'%';slider.setAttribute('aria-valuetext',value+'%');const peer=peers.get(p.id);if(peer)applyRemoteVolume(peer,p.id);};
 slider.addEventListener('input',apply);wrap.append(label,slider,out);header.append(wrap);out.textContent=slider.value+'%';
}
function addQualityControl(host,card,video,id){
 const controls=el('div','stream-player-controls'),menu=el('div','stream-quality'),select=el('select'),fpsSelect=el('select'),info=el('small','stream-quality-info');
 controls.dataset.peer=id;menu.hidden=true;
 const play=button('stream-player-button','',()=>{
  video.dataset.userPaused=String(!video.paused);
  if(video.paused)video.play().catch(()=>{});
  else video.pause();
 },'Pausar transmissão');
 const syncPlay=()=>{setIcon(play,video.paused?'play':'pause');play.setAttribute('aria-label',video.paused?'Reproduzir transmissão':'Pausar transmissão');play.title=play.getAttribute('aria-label');};
 video.addEventListener('play',syncPlay);video.addEventListener('pause',syncPlay);syncPlay();
 const full=buttonWithIcon('stream-player-button',host.classList.contains('stream-viewer')?'minimize':'maximize',host.classList.contains('stream-viewer')?'Alternar tela cheia':'Expandir transmissão',()=>toggleStreamFullscreen(card));
 const more=buttonWithIcon('stream-player-button stream-player-more','more','Configurações da transmissão',()=>{menu.hidden=!menu.hidden;more.setAttribute('aria-expanded',String(!menu.hidden));});
 more.setAttribute('aria-expanded','false');
 for(const key of ['auto','144','240','360','480','720','1080','1440','2160']){const opt=el('option','',key==='auto'?'Automática':key==='2160'?'4K · 2160p':key+'p');opt.value=key;select.append(opt);}
 for(const key of fpsOptions){const opt=el('option','',key==='auto'?'Automático':key+' FPS');opt.value=key;fpsSelect.append(opt);}
 select.value=watchQuality.get(id)||'auto';fpsSelect.value=watchFps.get(id)||'auto';
 select.setAttribute('aria-label','Qualidade da transmissão');fpsSelect.setAttribute('aria-label','Taxa de quadros da transmissão');
 select.onchange=()=>{watchQuality.set(id,select.value);refreshQualityInfo(id);requestVideoSettings(id);};
 fpsSelect.onchange=()=>{watchFps.set(id,fpsSelect.value);refreshQualityInfo(id);requestVideoSettings(id);};
 const q=el('label','','Qualidade de vídeo'),f=el('label','','Taxa de quadros');q.append(select);f.append(fpsSelect);menu.append(q,f,info);controls.append(menu,play,el('span','stream-player-live','● AO VIVO'),full,more);host.append(controls);
 controls.addEventListener('keydown',e=>{if(e.key==='Escape'&&!menu.hidden){e.stopPropagation();menu.hidden=true;more.setAttribute('aria-expanded','false');more.focus();}});
 controls.addEventListener('focusout',e=>{if(e.relatedTarget&&!controls.contains(e.relatedTarget)){menu.hidden=true;more.setAttribute('aria-expanded','false');}});
 video.addEventListener('resize',()=>reportQuality(id,video,controls));reportQuality(id,video,controls);
}
const playbackSamples=new WeakMap();
async function sampleScreen(p,video){
 const {id}=p;
 const reports=await p.receivers.screen?.getStats();
 if(!activePeer(p)||!watchedScreen.has(id)||!video.isConnected)return;
 const row=[...(reports?.values()||[])].find(r=>r.type==='inbound-rtp'&&(r.kind||r.mediaType)==='video');
 const previous=p.frameSample,now=performance.now();
 if(row){
  p.receivedCodec=reports.get(row.codecId)?.mimeType?.split('/')[1];
  const metrics=window.voxoraStreamPerformance.sampleInbound(row,previous);
  const playback=video.getVideoPlaybackQuality?.();
  const previousPlayback=playbackSamples.get(video);
  if(playback&&previousPlayback?.id===row.id&&now>previousPlayback.now){
   const presented=playback.totalVideoFrames-playback.droppedVideoFrames-previousPlayback.presented;
   if(presented>=0)metrics.presentedFps=1000*presented/(now-previousPlayback.now);
  }
  if(playback)playbackSamples.set(video,{id:row.id,now,presented:playback.totalVideoFrames-playback.droppedVideoFrames});
  if(Number.isFinite(row.jitter))metrics.jitterMs=row.jitter*1000;
  p.receiveDiagnostics=metrics;p.receivedKbps=metrics.kbps;
  if(Number.isFinite(metrics.fps))actualFps.set(id,metrics.fps);else actualFps.delete(id);
  if((row.framesDecoded||0)>0&&(!previous||row.id!==previous.id||row.framesDecoded>previous.framesDecoded)){
   p.lastScreenFrame=now;
   p.screenRecoveryMessage='';
  }
  p.frameSample=row;
 }
 if(video.dataset.userPaused==='true'){
  p.lastScreenFrame=now;
 }else if(document.visibilityState==='visible'&&now-p.lastScreenFrame>=6500){
  if(video.paused)video.play().catch(()=>{});
  if(p.screenAttempts<2){
   p.screenAttempts++;
   p.lastScreenFrame=now;
   p.screenRecoveryMessage='Recuperando a transmissão…';
   await sendWatch(id);
   if(activePeer(p)&&watchedScreen.has(id))requestMediaRecovery(p);
  }else p.screenRecoveryMessage='Transmissão interrompida. Pare de assistir e tente novamente.';
 }
 refreshQualityInfo(id);
 const notice=document.querySelector('.stream-card[data-peer="'+CSS.escape(id)+'"] .stream-recovery');
 if(notice){notice.textContent=p.screenRecoveryMessage||'';notice.hidden=!p.screenRecoveryMessage;}
}
async function adaptScreen(p){
 const sender=p.pc.getTransceivers()[1]?.sender,track=sender?.track;
 if(!track){p.adaptation=null;p.adaptiveQuality='auto';p.adaptationTrack=null;return;}
 if(p.adaptationTrack!==track){p.adaptation=null;p.adaptiveQuality='auto';p.adaptationTrack=track;}
 const revision=p.qualityRevision;
 const reports=await sender.getStats();
 if(!activePeer(p)||!p.wantScreen||sender.track!==track||p.qualityRevision!==revision)return;
 const row=[...reports.values()].find(r=>r.type==='outbound-rtp'&&(r.kind||r.mediaType)==='video');
 if(!row)return;
 const metrics=window.voxoraStreamPerformance.sampleOutbound(row,p.encodeSample);
 p.encodeSample=row;
 const source=reports.get(row.mediaSourceId);
 const summary=[Number.isFinite(source?.framesPerSecond)?Math.round(source.framesPerSecond)+' FPS na origem':'',
  Number.isFinite(metrics.fps)?Math.round(metrics.fps)+' FPS codificados':'',
  Number.isFinite(metrics.encodeMs)?metrics.encodeMs.toFixed(1)+' ms/quadro':'',
  row.powerEfficientEncoder===true?'encoder eficiente':''].filter(Boolean).join(' · ');
 p.encodeSummary=summary;
 if(p.videoQuality!=='auto')return;
 const overloaded=metrics.encodeMs!==null&&metrics.encodeMs*metrics.fps>950;
 const reason=overloaded&&row.qualityLimitationReason==='none'?'cpu':row.qualityLimitationReason;
 p.adaptation=window.voxoraStreamPerformance.nextAdaptation(p.adaptation,reason);
 const quality=p.adaptation.quality;
 if(quality!==p.adaptiveQuality){
  await enqueuePeer(p,async()=>{
   if(!p.wantScreen||p.videoQuality!=='auto'||sender.track!==track||p.qualityRevision!==revision)return;
   const previous=p.adaptiveQuality;p.adaptiveQuality=quality;
   if(!await applyVideoQuality(p)){p.adaptiveQuality=previous;p.adaptation={quality:previous,bad:0,good:0};}
  });
 }
}
async function pollStreamPerformance(p,video){
 if(p.performanceBusy)return;
 p.performanceBusy=true;
 try{
  if(video&&watchedScreen.has(p.id))await sampleScreen(p,video).catch(()=>{});
  if(activePeer(p)&&!reconnecting&&p.wantScreen)await adaptScreen(p).catch(()=>{});
 }finally{p.performanceBusy=false;}
}
setInterval(()=>{
 if(!voice||reconnecting)return;
 if(screen){
  tuneCapture();
  const live=document.querySelector('.stream-card[data-peer="'+CSS.escape(client)+'"] .live');
  if(live){
   const title=[...peers.values()].filter(p=>p.wantScreen&&p.encodeSummary).map((p,i)=>'Espectador '+(i+1)+' · '+p.encodeSummary).join('\n');
   if(live.title!==title)live.title=title;
  }
 }
 for(const [id,p] of peers){
  if(!watchedScreen.has(id)&&!p.wantScreen)continue;
  const video=watchedScreen.has(id)&&document.querySelector('.stream-card[data-peer="'+CSS.escape(id)+'"] video');
  if((video&&watchedScreen.has(id))||p.wantScreen)pollStreamPerformance(p,video&&streamViewer?.source===video?streamViewer.video:video).catch(()=>{});
 }
},2000);
function refreshQualityInfo(id){for(const controls of document.querySelectorAll('.stream-player-controls')){if(controls.dataset.peer!==id)continue;controls.querySelector('select[aria-label="Qualidade da transmissão"]').value=watchQuality.get(id)||'auto';controls.querySelector('select[aria-label="Taxa de quadros da transmissão"]').value=watchFps.get(id)||'auto';const video=controls.parentElement.querySelector('video');if(video)reportQuality(id,video,controls);}}

const group=()=>state?.groups.find(g=>g.id===gid);const room=()=>group()?.channels.find(c=>c.id===cid);const voiceRoom=()=>state?.groups.find(g=>g.id===voice?.group)?.channels.find(c=>c.id===voice?.channel);const initials=n=>n.trim().split(/\s+/).slice(0,2).map(s=>s[0]?.toUpperCase()).join('');const avatar=(n,small=false,online=false,photo=null)=>{const a=el('div','avatar'+(small?' mini':'')+(online?' online':''),initials(n));a.setAttribute('aria-hidden','true');let h=0;for(const c of n)h=(h*31+c.charCodeAt(0))%360;a.style.background=`hsl(${h} 36% 39%)`;if(photo)paintAvatar(a,n,photo);return a;};
async function api(path,data){const r=await fetch('/api/'+path,data===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});const o=await r.json();if(!r.ok)throw Object.assign(Error(o.error||'Falha na requisição.'),{status:r.status,code:o.code});return o;}
function toast(t,bad=false){$('toast').textContent=t;$('toast').className='toast'+(bad?' bad':'');$('toast').hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('toast').hidden=true,4500);}const safe=fn=>async(...args)=>{try{return await fn(...args)}catch(e){toast(e.message||String(e),true);}};
function setState(s){if(!s?.me)return;state=s;if(gid&&!group()){gid=null;cid=null;}if(cid&&!room())cid=group()?.channels[0]?.id||null;if(voice&&!reconnecting&&(!voiceRoom()||!voiceRoom().participants.some(p=>p.id===client))&&!joining){cleanupVoice();toast('A chamada foi desconectada.',true);}render();if(!reconnecting)syncPeers();}
// Ordered realtime snapshots, not possibly out-of-order HTTP responses, drive participant sounds.
let callSoundRoster=null;
function updateCallSoundRoster(snapshot){
 if(!voice||reconnecting){callSoundRoster=null;return;}
 const participants=snapshot?.groups?.find(g=>g.id===voice.group)?.channels?.find(c=>c.id===voice.channel)?.participants||[];
 if(!participants.some(p=>p.id===client)){callSoundRoster=null;return;}
 const ids=new Set(participants.filter(p=>p.id!==client).map(p=>p.id));
 const previous=callSoundRoster;callSoundRoster={call:voice,ids};
 if(previous?.call!==voice)return;
 let index=0;for(const id of ids)if(!previous.ids.has(id))playEffect('participant-join',index++*.28);
}
function connect(){
 clearTimeout(eventRetryTimer);eventRetryTimer=null;
 es?.close();ready=false;
 const source=new EventSource('/api/events?client='+encodeURIComponent(client));es=source;
 socialInterface.subscribe(source);
 source.addEventListener('ready',()=>{if(es!==source)return;eventRetryDelay=1000;ready=true;$('connection-dot').classList.add('connected');$('connection-dot').title='Conectado';if(reconnecting)resumeCall();});
 source.addEventListener('state',e=>{if(es===source){const next=JSON.parse(e.data);updateCallSoundRoster(next);updateIncoming(next);setState(next);}});
 source.addEventListener('message-notice',e=>{
  if(es!==source||!ready)return;
  const {id,group,channel}=JSON.parse(e.data);
  notifyMessage(id,gid===group&&cid===channel);
 });
 source.addEventListener('social-notification',e=>{
  if(es!==source||!ready)return;
  const {id,conversation}=JSON.parse(e.data);
  notifyMessage(id,socialInterface.isViewingConversation(conversation));
 });
 source.addEventListener('call-invite',e=>{if(es===source&&ready)showIncoming(JSON.parse(e.data));});
 source.addEventListener('call-displaced',e=>{
  if(es===source)showCallDisplaced(JSON.parse(e.data).call);
 });
 source.addEventListener('signal',e=>{if(es===source&&ready)receive(JSON.parse(e.data));});
 source.onerror=()=>{
  if(es!==source)return;
  connectionLost();
  // The browser retries interrupted streams, but stops after an HTTP rejection.
  if(source.readyState!==EventSource.CLOSED||!navigator.onLine)return;
  eventRetryTimer=setTimeout(async()=>{
   eventRetryTimer=null;
   if(es!==source||!state||!navigator.onLine)return;
   try{await api('state');}
   catch(e){
    if(es===source&&(e.status===401||e.status===403)){location.reload();return;}
   }
   if(es===source&&state&&navigator.onLine)connect();
  },eventRetryDelay);
  eventRetryDelay=Math.min(eventRetryDelay*2,15000);
 };
}
function connectionLost(){
 clearRing();callSoundRoster=null;
 ready=false;$('connection-dot').classList.remove('connected');$('connection-dot').title='Reconectando';
 if(!voice)return;
 const first=!reconnecting;reconnecting=true;reconnectEpoch++;clearTimeout(reconnectTimer);reconnectTimer=null;
 applyMicGate();for(const t of [...(screen?.getTracks()||[]),...(camera?.getTracks()||[])])t.enabled=false;
 for(const p of peers.values()){for(const entry of p.audioOutput||[]){entry.a.muted=true;disconnectRemoteAudio(entry);}clearTimeout(p.restartTimer);p.pc.close();}
 peers.clear();remote.clear();actualFps.clear();$('remote-audio').replaceChildren();render();
 if(first)toast('Conexão perdida. Reconectando automaticamente à chamada…',true);
}
function showCallDisplaced(call){
 if(!call||call!==(voice?.call||lastCall))return;
 lastCall=null;
 if(voice)cleanupVoice();
 render();toast('A chamada foi transferida para outro dispositivo.',true);
}
function scheduleResume(){clearTimeout(reconnectTimer);if(voice&&reconnecting&&ready&&!joining)reconnectTimer=setTimeout(resumeCall,1500);}
function resumeCall(){
 if(!voice||!reconnecting||!ready||joining||resumeInFlight)return;
 const target=voice,epoch=reconnectEpoch;
 const valid=()=>voice===target&&reconnecting&&ready&&reconnectEpoch===epoch;
 resumeInFlight=(async()=>{
  try{
   const r=await api('voice',{group:target.group,channel:target.channel,client,muted,call:target.call,resume:true});
   if(!valid())return;
   const s=await api('status',{client,call:target.call,muted,screen:!!screen,camera:!!camera});
   if(!valid())return;
   reconnecting=false;applyMicGate();for(const t of [...(screen?.getTracks()||[]),...(camera?.getTracks()||[])])t.enabled=true;
   setState(s.state||r.state);updateCallSoundRoster(s.state||r.state);for(const [id,p] of peers)applyRemoteVolume(p,id);
   if(voice===target){playEffect('join');toast('Conexão recuperada. Você voltou à chamada.');}
  }catch(e){
   if(!valid())return;
   if(e.code==='CALL_DISPLACED'){showCallDisplaced(target.call);return;}
   if(e.code==='CALL_ENDED'||[400,401,403,404].includes(e.status)||(e.status===409&&/cheio/i.test(e.message))){
    cleanupVoice();render();toast('Não foi possível voltar à chamada: '+e.message,true);
   }
  }
 })().finally(()=>{resumeInFlight=null;scheduleResume();});
}
window.addEventListener('offline',()=>{clearTimeout(eventRetryTimer);eventRetryTimer=null;if(es){es.close();es=null;}connectionLost();});
window.addEventListener('online',()=>{if(state&&!es)connect();else if(reconnecting&&ready)resumeCall();});
async function start(s){if(window.voxoraFullscreen)unlockNotifications();state=s;loadVoicePrefs();gid=cid=null;$('auth').hidden=true;$('app').hidden=false;render();connect();if(pendingInvite){const code=pendingInvite;pendingInvite=null;clearInviteURL();joinGroup(code);}iceConfigRequest=api('ice').then(config=>{ice=config;}).catch(()=>{toast('Configuração de mídia indisponível.');});}
const [authCodeLabel,authCode]=settingsField('Código de autenticação ou recuperação','text','',{name:'code',autocomplete:'one-time-code',maxLength:32});authCodeLabel.hidden=true;authCode.disabled=true;$('auth-submit').before(authCodeLabel);
$('auth-switch').onclick=()=>{authCodeLabel.hidden=true;authCode.disabled=true;authCode.value='';register=!register;$('auth-title').textContent=register?'Crie sua conta':'Entre na sua conta';$('auth-sub').textContent=register?'Comece seu próprio espaço de conexão.':'Seu espaço está esperando por você.';$('auth-submit').textContent=register?'Criar conta →':'Entrar na Voxora →';$('switch-text').textContent=register?'Já tem conta?':'Ainda não tem uma conta?';$('auth-switch').textContent=register?'Entrar':'Criar conta';$('auth-form').password.autocomplete=register?'new-password':'current-password';$('auth-error').textContent='';};
$('auth-form').onsubmit=async e=>{e.preventDefault();$('auth-error').textContent='';$('auth-submit').disabled=true;try{const result=await api(register?'register':'login',Object.fromEntries(new FormData(e.target)));if(result.twoFactorRequired){authCodeLabel.hidden=false;authCode.disabled=false;authCode.focus();return;}await start(result);e.target.reset();authCodeLabel.hidden=true;authCode.disabled=true;}catch(err){$('auth-error').textContent=err.message;}finally{$('auth-submit').disabled=false;}};
function selectGroup(id){closeSettings();$('profile-menu').open=false;gid=id;cid=group()?.channels[0]?.id||null;render();if(innerWidth<=680)$('app').classList.add('show-sidebar');syncPanelControls();}
function selectChannel(id){closeSettings();$('profile-menu').open=false;cid=id;$('app').classList.remove('show-sidebar');render();}
function modal(title,desc,fields,submit,action){$('modal-title').textContent=title;$('modal-desc').textContent=desc;$('modal-fields').replaceChildren(...fields);$('modal-submit').textContent=submit;$('modal-error').textContent='';modalAction=action;$('modal').showModal();}
function field(label,name,placeholder){const l=el('label','',label);const i=el('input');i.name=name;i.placeholder=placeholder;i.maxLength=40;i.required=true;l.append(i);return l;}
$('modal-close').onclick=$('modal-cancel').onclick=()=>$('modal').close();$('modal-form').onsubmit=async e=>{e.preventDefault();$('modal-submit').disabled=true;try{await modalAction(new FormData(e.target));$('modal').close();}catch(err){$('modal-error').textContent=err.message;}finally{$('modal-submit').disabled=false;}};
function createGroup(){modal('Criar um grupo','Seu espaço permanente para conversar e compartilhar telas.',[field('Nome do grupo','name','Ex.: Galera do cinema')],'Criar grupo',async f=>{const r=await api('groups',{name:f.get('name')});setState(r.state);selectGroup(r.group);toast('Grupo criado!');});}
function parseInvite(value){const text=String(value||'').trim();if(/^[a-f0-9]{10}$/i.test(text))return text.toUpperCase();try{const url=new URL(text);const code=url.searchParams.get('invite');if(['http:','https:'].includes(url.protocol)&&/^[a-f0-9]{10}$/i.test(code||'')){if(url.origin!==location.origin)throw Error('Este convite pertence a outro endereço. Abra o link original no navegador.');return code.toUpperCase();}}catch(e){if(e.message.startsWith('Este convite'))throw e;}throw Error('Cole um link de convite válido ou um código de 10 caracteres.');}
let pendingInvite=new URL(location.href).searchParams.get('invite');$('auth-invite').hidden=!pendingInvite;
function clearInviteURL(){const url=new URL(location.href);url.searchParams.delete('invite');history.replaceState(null,'',url.pathname+url.search+url.hash);}
function joinGroup(prefill=''){const input=field('Link ou código de convite','code','Cole o link ou código aqui');input.querySelector('input').maxLength=2048;input.querySelector('input').value=typeof prefill==='string'?prefill:'';modal('Entrar em um grupo',prefill?'Você recebeu um convite. Confirme para entrar no grupo ou sala.':'Cole o link que seu amigo enviou. Você também pode usar o código.',[input],'Entrar',async f=>{const r=await api('invite',{code:parseInvite(f.get('code'))});setState(r.state);selectGroup(r.group);if(r.channel)selectChannel(r.channel);toast('Convite aceito! O grupo está salvo na sua conta.');});}
async function copyText(value,input){try{if(navigator.clipboard){await navigator.clipboard.writeText(value);return;}}catch{}input.focus();input.select();if(!document.execCommand('copy'))throw Error('Selecione e copie o texto manualmente.');}
function inviteLink(code){const url=new URL('/',location.origin);url.searchParams.set('invite',code);return url.href;}

function createChannel(type){if(!gid)return;const target=gid;const check=el('label','check-label');const cb=el('input');cb.type='checkbox';cb.name='private';check.append(cb,document.createTextNode('Sala privada (acesso por convite)'));modal('Criar canal de '+(type==='voice'?'voz':'texto'),'Os membros poderão acessar canais públicos sem digitar novos códigos.',[field('Nome do canal','name',type==='voice'?'Ex.: Noite de jogos':'Ex.: conversas'),check],'Criar canal',async f=>{const r=await api('channels',{group:target,type,name:f.get('name'),private:f.has('private')});setState(r.state);if(gid===target)selectChannel(r.channel);toast('Canal criado!');});}
function invite(code,title){if(!code)return;const link=inviteLink(code),linkField=field('Link de convite','link',''),linkInput=linkField.querySelector('input');linkInput.value=link;linkInput.readOnly=true;linkInput.required=false;linkInput.maxLength=2048;linkInput.onclick=()=>linkInput.select();const codeField=field('Ou use o código','invite-code',''),codeInput=codeField.querySelector('input');codeInput.value=code;codeInput.readOnly=true;codeInput.required=false;const copyCode=button('secondary','Copiar código',safe(async()=>{await copyText(code,codeInput);toast('Código copiado!');}));const codeRow=el('div','invite-code-row');codeRow.append(codeField,copyCode);const local=['localhost','127.0.0.1','[::1]'].includes(location.hostname);const note=el('p','invite-note',local?'Este link local só funciona neste computador. Publique a Voxora em HTTPS para convidar amigos de outros computadores.':'Quem abrir o link poderá entrar após fazer login ou criar uma conta. Compartilhe apenas com quem você deseja convidar.');modal(title,'Compartilhe este link com seus amigos.',[linkField,codeRow,note],'Copiar link',async()=>{await copyText(link,linkInput);toast('Link de convite copiado!');});}
$('add-group').onclick=createGroup;$('join-group').onclick=()=>joinGroup();$('home').onclick=()=>{closeSettings();gid=cid=null;$('profile-menu').open=false;$('app').classList.remove('show-sidebar','show-members');render();socialInterface.refreshSoon();};$('top-invite').onclick=$('invite').onclick=()=>invite(group()?.code,'Convite do grupo');$('room-invite').onclick=()=>invite(room()?.code,'Convite da sala');function syncPanelControls(){
 const app=$('app');
 $('mobile-menu').setAttribute('aria-expanded',String(app.classList.contains('show-sidebar')));
 $('members-toggle').setAttribute('aria-expanded',String(!app.classList.contains('vox-social-directory-open')&&(innerWidth<=1100?app.classList.contains('show-members'):!app.classList.contains('hide-members'))));
}
$('mobile-menu').onclick=()=>{
 const open=$('app').classList.toggle('show-sidebar');
 syncPanelControls();
 if(open)$('mobile-menu-close').focus();
};
$('mobile-menu-close').onclick=()=>{
 $('app').classList.remove('show-sidebar');
 syncPanelControls();
 $('mobile-menu').focus();
};
$('members-toggle').onclick=()=>{
 $('app').classList.toggle(innerWidth<=1100?'show-members':'hide-members');
 syncPanelControls();
};
window.addEventListener('resize',syncPanelControls);
document.addEventListener('keydown',event=>{
 if(event.key!=='Escape'||event.defaultPrevented||document.querySelector('dialog[open]'))return;
 const app=$('app');
 if(app.classList.contains('show-members')&&innerWidth<=1100){
  app.classList.remove('show-members');
  $('members-toggle').focus();
 }else if(app.classList.contains('show-sidebar')&&innerWidth<=680){
  app.classList.remove('show-sidebar');
  $('mobile-menu').focus();
 }
 syncPanelControls();
});$('logout').onclick=()=>{$('profile-menu').open=false;modal('Sair da conta?','Você poderá entrar novamente quando quiser. Seus grupos e mensagens continuarão salvos.',[],'Sair da conta',async()=>{await api('logout',{});es?.close();cleanupVoice();state=null;location.reload();});};document.addEventListener('click',e=>{if(!$('profile-menu').contains(e.target))$('profile-menu').open=false;});document.addEventListener('keydown',e=>{if(e.key==='Escape')$('profile-menu').open=false;});
function refreshRegion(node,key,fn){const sig=JSON.stringify(key);if(node.dataset.renderSig===sig)return;node.dataset.renderSig=sig;fn();}
function render(){if(!state)return;$('members-toggle').hidden=false;const g=group(),c=room();refreshRegion($('groups'),[gid,state.groups.map(x=>[x.id,x.name,x.artwork,x.channels.some(c=>c.participants.length)])],()=>{$('groups').replaceChildren(...state.groups.map(x=>{const b=button('group-button'+(x.id===gid?' active':''),initials(x.name),()=>selectGroup(x.id),x.name);const image=socialInterface.artworkImage(x,'icon');if(image)b.replaceChildren(image);const active=x.channels.some(c=>c.participants.length);b.classList.toggle('vox-server-live',active);b.setAttribute('aria-label',x.name+(active?' · chamada em andamento':''));if(x.id===gid)b.setAttribute('aria-current','page');return b;}));});socialInterface.serverArtwork(g);$('group-name').textContent=g?.name||'Início';$('sidebar-invite').hidden=!g;$('top-invite').hidden=!g;$('my-name').textContent=state.me.name;refreshRegion($('my-avatar'),[state.me.name,state.me.avatar],()=>paintAvatar($('my-avatar'),state.me.name,state.me.avatar));refreshRegion($('channels'),[gid,cid,state.me.id,g?.channels.map(ch=>[ch.id,ch.name,ch.type,ch.private,ch.participants]),g?null:state.groups.map(x=>[x.id,x.name])],()=>{$('channels').replaceChildren();if(g){for(const type of ['text','voice']){const head=el('div','channel-section');head.append(el('span','',type==='text'?'CANAIS DE TEXTO':'CANAIS DE VOZ'),buttonWithIcon('icon-button','plus','Criar canal',()=>createChannel(type)));$('channels').append(head);for(const ch of g.channels.filter(x=>x.type===type)){const b=button('channel'+(ch.id===cid?' active':''),'',()=>selectChannel(ch.id));const symbol=el('span','channel-symbol');symbol.append(iconSvg(type==='text'?'hash':'volume'));b.append(symbol,el('span','ch-name',ch.name));if(ch.private){const lock=iconSvg('lock');lock.classList.add('channel-lock');b.append(lock);b.setAttribute('aria-description','Canal privado');}$('channels').append(b);if(ch.participants.length){const list=el('div','channel-participants');for(const p of ch.participants){const line=bindUserContext(button('mini-person member-profile','',null),{...p,id:p.user,online:true});line.dataset.voicePeer=p.id;line.append(avatar(p.name,true,false,p.avatar),el('span','',p.name+(p.screen?' · AO VIVO':'')));if(p.muted){line.append(iconSvg('micOff'));line.setAttribute('aria-description','Microfone desligado');}list.append(line);}$('channels').append(list);}}}}else {const head=el('div','channel-section');head.append(el('span','','MEUS GRUPOS'));$('channels').append(head);for(const x of state.groups){const b=button('channel home-group','',()=>selectGroup(x.id));b.append(avatar(x.name,true),el('span','ch-name',x.name));$('channels').append(b);}if(!state.groups.length)$('channels').append(el('p','empty','Crie um grupo ou entre com um convite para começar.'));}});$('channel-icon').replaceChildren(iconSvg(c?(c.type==='text'?'hash':'volume'):'home'));$('channel-name').textContent=c?.name||'Início';$('channel-sub').textContent=c?(c.type==='voice'?`${c.participants.length} participante(s) · canal de voz`:'Canal de texto'):'Seu universo de conexões';$('room-invite').hidden=!c?.code;$('member-count').textContent=g?.members.length||0;refreshRegion($('member-list'),[gid,state.me.id,g?.members],()=>{$('member-list').replaceChildren();if(g)for(const online of [true,false]){const members=g.members.filter(m=>m.online===online);$('member-list').append(el('h3','',`${online?'ONLINE':'OFFLINE'} — ${members.length}`));for(const m of members){const row=bindUserContext(button('member member-profile'+(online?'':' offline'),'',null),m);row.append(avatar(m.name,false,online,m.avatar),el('span','',m.name+(m.id===state.me.id?' (você)':'')));$('member-list').append(row);}}});renderDock();if(settingsPage){$('channel-name').textContent='Configurações';$('channel-sub').textContent='Personalize sua experiência';$('channel-icon').replaceChildren(iconSvg('settings'));$('room-invite').hidden=true;$('top-invite').hidden=true;renderSettings();}else if(!socialInterface.render()) renderContent(c,g);else viewKey='social';if(settingsPage)socialInterface.render();syncPanelControls();syncStreamViewer();}
let viewKey='',chatCount=-1;
function renderContent(c,g){const content=$('content'),key=c?.id||'home';const changed=key!==viewKey;if(changed){viewKey=key;chatCount=-1;content.replaceChildren();}if(!c){const homeSignature=JSON.stringify(state.groups.map(x=>[x.id,x.name,x.members.length]));if(!changed&&content.childNodes.length&&content.dataset.homeSignature===homeSignature)return;content.dataset.homeSignature=homeSignature;const wrap=el('div','welcome');wrap.append(el('div','eyebrow','O SEU ESPAÇO COMEÇA AQUI'),el('h1','',`Olá, ${state.me.name.split(' ')[0]}.`),el('p','','Reúna seus amigos em um grupo. Entre em uma sala de voz, converse e compartilhe sua tela sem complicação.'));const grid=el('div','welcome-grid');for(const [ico,title,desc,fn] of [['+','Criar um grupo','Monte um espaço para sua galera.',createGroup],['↗','Entrar em um grupo','Cole um link ou código de convite.',()=>joinGroup()]]){const b=button('welcome-card','',fn);b.append(el('span','tile-icon',ico),el('b','',title),el('small','',desc));grid.append(b);}wrap.append(grid);if(state.groups.length){const title=el('h2','home-title','Meus grupos');const list=el('div','saved-groups');for(const x of state.groups){const b=button('saved-group','',()=>selectGroup(x.id));const info=el('div','saved-info');info.append(el('strong','',x.name),el('small','',`${x.members.length} membro(s)`));b.append(avatar(x.name),info,el('span','saved-arrow','→'));list.append(b);}wrap.append(title,list);}content.replaceChildren(wrap);return;}
if(c.type==='text'){const messages=c.messages||[],profiles=JSON.stringify(g.members.map(m=>[m.id,m.name,m.avatar]));if(!changed&&chatCount===messages.length&&content.dataset.last===messages.at(-1)?.id&&content.dataset.profiles===profiles)return;content.dataset.profiles=profiles;const draft=changed?'':content.querySelector('.composer input:not([type=file])')?.value||'';const focused=document.activeElement===content.querySelector('.composer input:not([type=file])');const atBottom=content.scrollHeight-content.scrollTop-content.clientHeight<100;chatCount=messages.length;content.dataset.last=messages.at(-1)?.id||'';const chat=el('div','chat');const head=el('div','chat-heading');head.append(el('div','eyebrow','INÍCIO DO CANAL'),el('h2','',`# ${c.name}`),el('p','','Este é o começo da conversa. Mande a primeira mensagem!'));chat.append(head);for(const m of messages){const row=el('article','message'),body=el('div','message-body'),meta=el('div');const author=g.members.find(u=>u.id===m.user);const name=author?bindUserContext(button('message-profile-name',author.name,null),author):el('strong','',m.name);meta.append(name,el('time','',new Date(m.time).toLocaleString('pt-BR',{dateStyle:'short',timeStyle:'short'})));body.append(meta);if(m.text)body.append(el('p','',m.text));const attachment=socialInterface.attachmentView(m.attachment);if(attachment)body.append(attachment);const photo=avatar(author?.name||m.name,false,false,author?.avatar);if(author){const profile=bindUserContext(button('message-profile-avatar','',null),author);profile.setAttribute('aria-label','Abrir perfil de '+author.name);profile.append(photo);row.append(profile,body);}else row.append(photo,body);chat.append(row);}const form=el('form','composer'),input=el('input');input.placeholder=`Mensagem em #${c.name}`;input.setAttribute('aria-label',input.placeholder);input.maxLength=2000;input.value=draft;const send=el('button','primary','Enviar');form.append(input,send);form.onsubmit=safe(async e=>{e.preventDefault();if(!input.value.trim())return;const text=input.value;input.value='';try{const r=await api('message',{group:g.id,channel:c.id,text});setState(r.state);}catch(e){input.value=text;throw e;}});socialInterface.attachComposer(form,async image=>{const query=new URLSearchParams({group:g.id,channel:c.id});await socialInterface.upload('channel-image?'+query,image);},chat);chat.append(form);content.replaceChildren(chat);if(changed||atBottom)content.scrollTop=content.scrollHeight;if(focused)input.focus();return;}
renderVoice(c,g,changed);}
let streamViewer=null;
function closeStreamViewer(){
 const active=streamViewer;if(!active)return;streamViewer=null;
 if(document.fullscreenElement===active.root)document.exitFullscreen().catch(()=>{});
 if(active.nativeHost)window.voxoraFullscreen.native(false).catch(()=>{});
 else if(active.nativeFallback)window.voxoraFullscreen?.set(false);
 active.video.srcObject=null;active.root.remove();
 active.source.autoplay=active.autoplay;
 if(active.resume&&active.source.isConnected&&active.source.srcObject)active.source.play().catch(()=>{});
 $('app').inert=false;
 if(active.button?.isConnected)active.button.focus({preventScroll:true});
}
function syncStreamViewer(){const active=streamViewer;if(!active)return;if(!active.source.isConnected||!active.source.srcObject){closeStreamViewer();return;}if(active.video.srcObject!==active.source.srcObject){active.video.srcObject=active.source.srcObject;active.video.play().catch(()=>{});}}
function fullscreenGlyph(){return iconSvg('maximize');}
function toggleStreamFullscreen(card){
 if(streamViewer){closeStreamViewer();return;}
 const source=card.querySelector('video');if(!source?.srcObject){toast('Aguarde a transmissão carregar.');return;}
 const root=el('section','stream-viewer');root.setAttribute('role','dialog');root.setAttribute('aria-modal','true');root.setAttribute('aria-label','Transmissão em tela cheia');
 const video=el('video');video.autoplay=true;video.playsInline=true;video.muted=true;video.srcObject=source.srcObject;
 const exit=buttonWithIcon('stream-viewer-exit','x','Sair da tela cheia',closeStreamViewer);exit.title='Sair da tela cheia (Esc)';root.append(video,exit);if(card.dataset.peer&&card.dataset.peer!==client)addQualityControl(root,card,video,card.dataset.peer);
 document.body.append(root);$('app').inert=true;
 const resume=!source.paused,autoplay=source.autoplay;
 source.autoplay=false;source.pause();
 const active={root,video,source,resume,autoplay,button:card.querySelector('.stream-fullscreen'),nativeHost:false,nativeFallback:false,entered:false};streamViewer=active;
 // Same viewer and controls everywhere; native window transition is delegated to Electron.
 const fallback=()=>{if(streamViewer!==active)return;if(typeof window.voxoraFullscreen?.set==='function'){active.nativeFallback=true;window.voxoraFullscreen.set(true);}};
 if(typeof window.voxoraFullscreen?.native==='function'){
  active.nativeHost=true;
  window.voxoraFullscreen.native(true).then(ok=>{if(streamViewer===active&&!ok)toast('Não foi possível ativar a tela cheia do Windows.',true);}).catch(()=>{if(streamViewer===active)toast('Não foi possível ativar a tela cheia do Windows.',true);});
 }else{
  try{if(root.requestFullscreen){Promise.resolve(root.requestFullscreen()).then(()=>{if(streamViewer===active){active.entered=document.fullscreenElement===root;if(!active.entered)fallback();}}).catch(fallback);}else fallback();}catch{fallback();}
 }
 video.play().catch(()=>{});exit.focus({preventScroll:true});
}
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&streamViewer){e.preventDefault();closeStreamViewer();}});
document.addEventListener('fullscreenchange',()=>{const active=streamViewer;if(active&&active.entered&&document.fullscreenElement!==active.root)closeStreamViewer();});
window.voxoraFullscreen?.onExit(()=>closeStreamViewer());
function sendWatch(id,notify=false){
 if(!voice||reconnecting||!peers.has(id))return Promise.resolve();
 const p=peers.get(id);
 const watchMedia={screen:watchedScreen.has(id),camera:watchedCamera.has(id)};
 p.watchQueue=(p.watchQueue||Promise.resolve()).then(()=>{
  if(activePeer(p)&&voice&&!reconnecting)return sendSignal(id,{watchMedia});
 }).catch(()=>{
  if(notify&&voice&&!reconnecting)toast('Não foi possível atualizar a transmissão. Tente novamente.',true);
 });
 return p.watchQueue;
}
function chooseWatch(id,kind,enabled){
 const set=kind==='screen'?watchedScreen:watchedCamera;
 if(enabled)set.add(id);else set.delete(id);
 const p=peers.get(id);
 if(p){
  if(kind==='screen'){
   p.lastScreenFrame=performance.now();p.screenAttempts=0;p.screenRecoveryMessage='';
   p.frameSample=null;p.receivedKbps=null;p.receivedCodec=null;p.receiveDiagnostics=null;actualFps.delete(id);
  }
  applyRemoteVolume(p,id);
 }
 sendWatch(id,true);
 for(const control of document.querySelectorAll('.participant-video-control')){
  if(control.dataset.mediaPeer===id&&control.dataset.mediaKind===kind)paintParticipantVideo(control);
 }
 render();
}
async function toggleCamera(){
 if(!voice||reconnecting||cameraPending)return;
 if(camera){const old=camera;camera=null;for(const p of peers.values())p.wantCamera=false;old.getTracks().forEach(t=>{t.onended=null;t.stop();});await updateTracks();await status();render();return;}
 if(!navigator.mediaDevices?.getUserMedia)throw Error('Câmera indisponível neste dispositivo.');
 cameraPending=true;const target=voice;let stream;
 try{const device=localStorage.getItem('voxora-camera');stream=await navigator.mediaDevices.getUserMedia({audio:false,video:{width:{ideal:1280},height:{ideal:720},frameRate:{ideal:30},...(device?{deviceId:{exact:device}}:{})}});
 if(target!==voice||reconnecting){stream.getTracks().forEach(t=>t.stop());return;}
 const track=stream.getVideoTracks().find(track=>track.readyState==='live');
 if(!track){stream.getTracks().forEach(track=>track.stop());throw new DOMException('Câmera indisponível','NotReadableError');}
 camera=stream;track.onended=()=>{if(camera===stream)safe(toggleCamera)();};await updateTracks();await status();render();
 }catch(error){
  if(['NotAllowedError','NotFoundError','NotReadableError','OverconstrainedError'].includes(error.name)){
   throw Error('Não foi possível ativar a câmera. Confira a permissão e o dispositivo selecionado.');
  }
  throw error;
 }finally{cameraPending=false;}
}
function cameraSettings(parent){const label=el('label','','Webcam'),select=el('select'),def=el('option','','Câmera padrão');def.value='';select.append(def);label.append(select);parent.append(label);
 navigator.mediaDevices?.enumerateDevices().then(devices=>{for(const d of devices.filter(x=>x.kind==='videoinput')){if(!d.deviceId)continue;const opt=el('option','',d.label||'Câmera '+select.options.length);opt.value=d.deviceId;select.append(opt);}select.value=localStorage.getItem('voxora-camera')||'';}).catch(()=>{});
 select.onchange=()=>{localStorage.setItem('voxora-camera',select.value);if(camera)toast('A seleção será usada quando você reativar a câmera.');};}
function paintSpeaking(){const local=!!voice&&!muted&&!reconnecting&&voicePrefs.volume>0&&micContext?.state==='running'&&(voicePrefs.mode==='auto'?lastSpeech>0&&performance.now()-lastSpeech<250:lastLevel>.025&&(voicePrefs.mode!=='ptt'||pttHeld));for(const node of document.querySelectorAll('[data-voice-peer]')){const id=node.dataset.voicePeer;const member=voiceRoom()?.participants.find(x=>x.id===id);node.classList.toggle('is-speaking',!!member&&!member.muted&&(id===client?local:speakingPeers.has(id)));}}
let speechPollBusy=false;
setInterval(async()=>{if(document.hidden||streamViewer)return;if(!voice||reconnecting){speakingPeers.clear();paintSpeaking();return;}if(speechPollBusy)return;speechPollBusy=true;const target=voice;
 try{await Promise.all([...peers].map(async([id,p])=>{const receiver=p.receivers.voice,entry=p.audioOutput?.[0],an=entry?.speechAnalyser;let level=0;
 if(an&&remoteAudioContext?.state==='running'){const arr=entry.speechSamples||(entry.speechSamples=new Float32Array(an.fftSize));an.getFloatTimeDomainData(arr);let sum=0;for(const x of arr)sum+=x*x;level=Math.sqrt(sum/arr.length);}
 try{for(const source of receiver?.getSynchronizationSources()||[])if(performance.now()-source.timestamp<500&&Number.isFinite(source.audioLevel))level=Math.max(level,source.audioLevel);
 if(receiver){const reports=await receiver.getStats();for(const row of reports.values()){if(row.type!=='inbound-rtp'||(row.kind||row.mediaType)!=='audio')continue;const prev=p.speechStats?.id===row.id?p.speechStats:null;if(Number.isFinite(row.audioLevel))level=Math.max(level,row.audioLevel);if(prev&&row.totalSamplesDuration>prev.duration&&row.totalAudioEnergy>=prev.energy)level=Math.max(level,Math.sqrt((row.totalAudioEnergy-prev.energy)/(row.totalSamplesDuration-prev.duration)));p.speechStats={id:row.id,duration:row.totalSamplesDuration,energy:row.totalAudioEnergy};}}}catch{}
 if(voice!==target||peers.get(id)!==p||reconnecting)return;if(level>.008&&receiver?.track?.readyState==='live'&&!receiver.track.muted)p.speechUntil=performance.now()+250;if(p.speechUntil>performance.now())speakingPeers.add(id);else speakingPeers.delete(id);
 }));}finally{speechPollBusy=false;paintSpeaking();}
},120);

/* Lucide Icons, https://lucide.dev/.
ISC License

Copyright (c) 2026 Lucide Icons and Contributors

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

---

Some Lucide icons are derived from Feather and use the MIT license.

The MIT License (MIT)

Copyright (c) 2013-present Cole Bemis

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
const uiIconNodes = {
  link: [["path",{"d":"m11 6 1.5-1.5a5 5 0 0 1 8.415 3.51A5 5 0 0 1 19.5 11.5L18 13"}],["path",{"d":"m13 18-1.5 1.5a5 5 0 0 1-8.415-3.51A5 5 0 0 1 4.5 12.5L6 11"}],["path",{"d":"m9 15 6-6"}]],
  enter: [["path",{"d":"m10 17 5-5-5-5"}],["path",{"d":"M15 12H3"}],["path",{"d":"M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"}]],
  mic: [["path",{"d":"M12 19v3"}],["path",{"d":"M19 10v2a7 7 0 0 1-14 0v-2"}],["rect",{"x":"9","y":"2","width":"6","height":"13","rx":"3"}]],
  micOff: [["path",{"d":"M12 19v3"}],["path",{"d":"M15 9.34V5a3 3 0 0 0-5.68-1.33"}],["path",{"d":"M16.95 16.95A7 7 0 0 1 5 12v-2"}],["path",{"d":"M18.89 13.23A7 7 0 0 0 19 12v-2"}],["path",{"d":"m2 2 20 20"}],["path",{"d":"M9 9v3a3 3 0 0 0 5.12 2.12"}]],
  headphones: [["path",{"d":"M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 18 0v7a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3"}]],
  audioOff: [["path",{"d":"M21 14h-1.343"}],["path",{"d":"M9.128 3.47A9 9 0 0 1 21 12v3.343"}],["path",{"d":"m2 2 20 20"}],["path",{"d":"M20.414 20.414A2 2 0 0 1 19 21h-1a2 2 0 0 1-2-2v-3"}],["path",{"d":"M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 2.636-6.364"}]],
  video: [["path",{"d":"m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5"}],["rect",{"x":"2","y":"6","width":"14","height":"12","rx":"2"}]],
  videoOff: [["path",{"d":"M10.66 6H14a2 2 0 0 1 2 2v2.5l5.248-3.062A.5.5 0 0 1 22 7.87v8.196"}],["path",{"d":"M16 16a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h2"}],["path",{"d":"m2 2 20 20"}]],
  screen: [["path",{"d":"m9 10 3-3 3 3"}],["path",{"d":"M12 13V7"}],["rect",{"width":"20","height":"14","x":"2","y":"3","rx":"2"}],["path",{"d":"M12 17v4"}],["path",{"d":"M8 21h8"}]],
  monitorOff: [["path",{"d":"M12 17v4"}],["path",{"d":"M17 17H4a2 2 0 0 1-2-2V5a2 2 0 0 1 1.184-1.826"}],["path",{"d":"m2 2 20 20"}],["path",{"d":"M8 21h8"}],["path",{"d":"M8.656 3H20a2 2 0 0 1 2 2v10a2 2 0 0 1-.293 1.042"}]],
  phone: [["path",{"d":"M13.832 16.568a1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 6.392 6.384"}]],
  phoneOff: [["path",{"d":"M10.1 13.9a14 14 0 0 0 3.732 2.668 1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2 18 18 0 0 1-12.728-5.272"}],["path",{"d":"M22 2 2 22"}],["path",{"d":"M4.76 13.582A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 .244.473"}]],
  phoneIncoming: [["path",{"d":"M16 2v6h6"}],["path",{"d":"m22 2-6 6"}],["path",{"d":"M13.832 16.568a1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 6.392 6.384"}]],
  settings: [["path",{"d":"M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915"}],["circle",{"cx":"12","cy":"12","r":"3"}]],
  users: [["path",{"d":"M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"}],["path",{"d":"M16 3.128a4 4 0 0 1 0 7.744"}],["path",{"d":"M22 21v-2a4 4 0 0 0-3-3.87"}],["circle",{"cx":"9","cy":"7","r":"4"}]],
  user: [["circle",{"cx":"12","cy":"8","r":"5"}],["path",{"d":"M20 21a8 8 0 0 0-16 0"}]],
  volume: [["path",{"d":"M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z"}],["path",{"d":"M16 9a5 5 0 0 1 0 6"}],["path",{"d":"M19.364 18.364a9 9 0 0 0 0-12.728"}]],
  volumeOff: [["path",{"d":"M11 4.702a.7.7 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.7.7 0 0 0 11 19.298z"}],["path",{"d":"m16.5 14.5 5-5"}],["path",{"d":"m16.5 9.5 5 5"}]],
  menu: [["path",{"d":"M4 5h16"}],["path",{"d":"M4 12h16"}],["path",{"d":"M4 19h16"}]],
  hash: [["line",{"x1":"4","x2":"20","y1":"9","y2":"9"}],["line",{"x1":"4","x2":"20","y1":"15","y2":"15"}],["line",{"x1":"10","x2":"8","y1":"3","y2":"21"}],["line",{"x1":"16","x2":"14","y1":"3","y2":"21"}]],
  home: [["path",{"d":"M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"}],["path",{"d":"M3 10a2 2 0 0 1 .709-1.528l7-6a2 2 0 0 1 2.582 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"}]],
  image: [["rect",{"width":"18","height":"18","x":"3","y":"3","rx":"2","ry":"2"}],["circle",{"cx":"9","cy":"9","r":"2"}],["path",{"d":"m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"}]],
  x: [["path",{"d":"M18 6 6 18"}],["path",{"d":"m6 6 12 12"}]],
  chevronUp: [["path",{"d":"m18 15-6-6-6 6"}]],
  more: [["circle",{"cx":"12","cy":"12","r":"1"}],["circle",{"cx":"12","cy":"5","r":"1"}],["circle",{"cx":"12","cy":"19","r":"1"}]],
  play: [["path",{"d":"M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z"}]],
  pause: [["rect",{"x":"14","y":"3","width":"5","height":"18","rx":"1"}],["rect",{"x":"5","y":"3","width":"5","height":"18","rx":"1"}]],
  maximize: [["path",{"d":"M8 3H5a2 2 0 0 0-2 2v3"}],["path",{"d":"M21 8V5a2 2 0 0 0-2-2h-3"}],["path",{"d":"M3 16v3a2 2 0 0 0 2 2h3"}],["path",{"d":"M16 21h3a2 2 0 0 0 2-2v-3"}]],
  minimize: [["path",{"d":"M8 3v3a2 2 0 0 1-2 2H3"}],["path",{"d":"M21 8h-3a2 2 0 0 1-2-2V3"}],["path",{"d":"M3 16h3a2 2 0 0 1 2 2v3"}],["path",{"d":"M16 21v-3a2 2 0 0 1 2-2h3"}]],
  lock: [["rect",{"width":"18","height":"11","x":"3","y":"11","rx":"2","ry":"2"}],["path",{"d":"M7 11V7a5 5 0 0 1 10 0v4"}]],
  unlock: [["rect",{"width":"18","height":"11","x":"3","y":"11","rx":"2","ry":"2"}],["path",{"d":"M7 11V7a5 5 0 0 1 9.9-1"}]],
  plus: [["path",{"d":"M5 12h14"}],["path",{"d":"M12 5v14"}]],
  eye: [["path",{"d":"M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"}],["circle",{"cx":"12","cy":"12","r":"3"}]],
  eyeOff: [["path",{"d":"M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.8 10.8 0 0 1-1.444 2.49"}],["path",{"d":"M14.084 14.158a3 3 0 0 1-4.242-4.242"}],["path",{"d":"M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143"}],["path",{"d":"m2 2 20 20"}]],
  messageCircle: [["path",{"d":"M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719"}]],
  userPlus: [["path",{"d":"M2 21a8 8 0 0 1 13.292-6"}],["circle",{"cx":"10","cy":"8","r":"5"}],["path",{"d":"M19 16v6"}],["path",{"d":"M22 19h-6"}]],
  userMinus: [["path",{"d":"M2 21a8 8 0 0 1 13.292-6"}],["circle",{"cx":"10","cy":"8","r":"5"}],["path",{"d":"M22 19h-6"}]],
  ban: [["circle",{"cx":"12","cy":"12","r":"10"}],["path",{"d":"M4.929 4.929 19.07 19.071"}]],
  check: [["path",{"d":"M20 6 9 17l-5-5"}]],
  arrowLeft: [["path",{"d":"m12 19-7-7 7-7"}],["path",{"d":"M19 12H5"}]],
};

function iconSvg(name) {
 const namespace='http://www.w3.org/2000/svg';
 const svg=document.createElementNS(namespace,'svg');
 const attributes={viewBox:'0 0 24 24',width:'20',height:'20',fill:'none',stroke:'currentColor',
  'stroke-width':'1.8','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true',
  focusable:'false','data-icon':name};
 for(const [key,value] of Object.entries(attributes))svg.setAttribute(key,value);
 const nodes=Object.hasOwn(uiIconNodes,name)?uiIconNodes[name]:uiIconNodes.home;
 for(const [tag,properties] of nodes){
  const element=document.createElementNS(namespace,tag);
  for(const [key,value] of Object.entries(properties))element.setAttribute(key,value);
  svg.append(element);
 }
 return svg;
}
function setIcon(node,name) {
 if(!node)return;
 const previous=node.querySelector(':scope > svg[data-icon]');
 if(previous?.getAttribute('data-icon')===name)return;
 const icon=iconSvg(name);
 if(previous)previous.replaceWith(icon);
 else node.prepend(icon);
}
function buttonWithIcon(className,name,label,action) {
 const node=button(className,'',action,label);
 node.setAttribute('aria-label',label);
 setIcon(node,name);
 return node;
}
const staticIcons={
 'add-group-icon':'plus','join-group-icon':'enter','rail-settings':'settings','channel-icon':'home',
 'profile-chevron':'chevronUp','profile-settings':'settings','settings-shortcut':'settings',
 'voice-settings':'settings','members-toggle':'users','mobile-menu':'menu','mobile-menu-close':'x',invite:'link',
 'top-invite':'link','room-invite':'link',leave:'phoneOff','modal-close':'x',
 'accept-call':'phone','decline-call':'phoneOff',
};
for(const [id,name] of Object.entries(staticIcons))setIcon($(id),name);
function updateCallIcons() {
 const controls=[
  ['mute',muted?'micOff':'mic',muted?'Ativar microfone':'Desativar microfone',muted],
  ['profile-mic',muted?'micOff':'mic',muted?'Ativar microfone':'Desativar microfone',muted],
  ['deafen',deaf?'audioOff':'headphones',deaf?'Ativar áudio':'Silenciar áudio',deaf],
  ['share',screen?'monitorOff':'screen',screen?'Parar transmissão':'Compartilhar tela',!!screen],
  ['camera',camera?'video':'videoOff',camera?'Desligar câmera':'Ativar câmera',!!camera],
 ];
 for(const [id,name,label,pressed] of controls){
  const node=$(id);
  setIcon(node,name);
  node.setAttribute('aria-label',label);
  node.setAttribute('aria-pressed',String(pressed));
  node.title=label;
 }
}
let notificationContext=null,ringTimer=null,ringExpiry=null,incomingCall=null;
const recentMessageNotices=new Set(),ringNotes=new Set();
async function unlockNotifications(event){
 if(event&&!event.isTrusted)return;
 try{
  const Audio=window.AudioContext||window.webkitAudioContext;
  if(!Audio)return;
  if(!notificationContext||notificationContext.state==='closed')notificationContext=new Audio();
  if(notificationContext.state!=='running')await notificationContext.resume();
 }catch{}
}
document.addEventListener('pointerup',unlockNotifications,{passive:true});
document.addEventListener('keydown',unlockNotifications);
document.addEventListener('click',unlockNotifications);
function notifyMessage(id,viewingChat){
 if(!id||recentMessageNotices.has(id))return;
 recentMessageNotices.add(id);
 if(recentMessageNotices.size>256)recentMessageNotices.delete(recentMessageNotices.values().next().value);
 const app=$('app');
 const reading=viewingChat&&!settingsPage&&document.visibilityState==='visible'&&document.hasFocus()&&
  !app.inert&&!app.classList.contains('show-sidebar');
 if(!reading)notifySound('message');
}
function notifySound(kind){
 if(localStorage.getItem('voxora-notify-'+kind)==='off'||notificationContext?.state!=='running')return;
 const volume=Math.max(0,Math.min(1,Number(localStorage.getItem('voxora-notify-volume')??'70')/100));
 if(!volume)return;
 const festive=localStorage.getItem('voxora-notify-theme')==='natal';
 const ring=kind==='ring';
 const notes=ring?(festive?[659,659,659,523,659,784]:[440,554,660,554]):(festive?[784,988,1175]:[740,988]);
 const now=notificationContext.currentTime;
 notes.forEach((hz,i)=>{
  const tone=notificationContext.createOscillator(),gain=notificationContext.createGain(),t=now+i*(ring?.17:.09);
  tone.type='sine';tone.frequency.value=hz;
  gain.gain.setValueAtTime(.0001,t);
  gain.gain.exponentialRampToValueAtTime(Math.max(.0002,.12*volume),t+.015);
  gain.gain.exponentialRampToValueAtTime(.0001,t+.13);
  tone.connect(gain);gain.connect(notificationContext.destination);
  tone.onended=()=>{ringNotes.delete(tone);tone.disconnect();gain.disconnect();};
  tone.start(t);tone.stop(t+.15);
  if(ring&&incomingCall)ringNotes.add(tone);
 });
}
function stopRingNotes(){
 for(const tone of ringNotes)tone.stop();
 ringNotes.clear();
}
function clearRing(){clearInterval(ringTimer);clearTimeout(ringExpiry);ringTimer=ringExpiry=null;stopRingNotes();incomingCall=null;$('incoming-call').hidden=true;}
function showIncoming(data){if(!state||!data||data.expires<=Date.now()||voice?.channel===data.channel)return;clearRing();incomingCall=data;$('incoming-caller').textContent=data.name+' está chamando você';$('incoming-room').textContent=data.room;$('incoming-call').hidden=false;notifySound('ring');ringTimer=setInterval(()=>notifySound('ring'),2500);ringExpiry=setTimeout(clearRing,Math.max(0,data.expires-Date.now()));}
function updateIncoming(snapshot){if(!incomingCall)return;const channel=snapshot.groups.find(g=>g.id===incomingCall.group)?.channels.find(c=>c.id===incomingCall.channel);if(!channel?.participants.some(p=>p.id===incomingCall.caller)||voice?.channel===incomingCall.channel)clearRing();}
$('accept-call').onclick=safe(async()=>{const call=incomingCall;if(!call)return;clearRing();selectGroup(call.group);selectChannel(call.channel);await joinVoice(call.group,call.channel);});
$('decline-call').onclick=clearRing;
function inviteMemberToCall(member){if(!voice||reconnecting)return;return api('call-invite',{client,group:voice.group,channel:voice.channel,target:member.id}).then(()=>toast('Convite de chamada enviado.'));}
async function previewNotification(kind){await unlockNotifications();notifySound(kind);}
function notificationSettings(card){
 for(const [key,label] of [['message','Som de mensagens'],['ring','Toque de ligação']]){
  const row=el('label','check-label'),check=el('input');
  check.type='checkbox';check.checked=localStorage.getItem('voxora-notify-'+key)!=='off';
  check.onchange=()=>{
   localStorage.setItem('voxora-notify-'+key,check.checked?'on':'off');
   if(key==='ring'&&!check.checked)stopRingNotes();
  };
  row.append(check,document.createTextNode(label));card.append(row);
 }
 const label=el('label','','Tema dos sons'),theme=el('select');
 for(const [value,title] of [['default','Padrão'],['natal','Natal']]){
  const option=el('option','',title);option.value=value;theme.append(option);
 }
 theme.value=localStorage.getItem('voxora-notify-theme')||'default';
 theme.onchange=()=>{
  localStorage.setItem('voxora-notify-theme',theme.value);
  previewNotification('message');
 };
 label.append(theme);
 const volumeLabel=el('label','','Volume das notificações'),volume=el('input');
 volume.type='range';volume.min='0';volume.max='100';volume.value=localStorage.getItem('voxora-notify-volume')||'70';
 volume.oninput=()=>{
  localStorage.setItem('voxora-notify-volume',volume.value);
  if(volume.value==='0')stopRingNotes();
 };
 volumeLabel.append(volume);
 card.append(label,volumeLabel,button('secondary','Testar toque',()=>previewNotification('ring')),
  button('secondary','Testar mensagem',()=>previewNotification('message')));
}

function remoteVideoStream(id,kind){
 const stream=remote.get(id)?.[kind];
 return stream?.getVideoTracks().some(track=>track.readyState==='live')?stream:null;
}
function paintParticipantVideo(control){
 const screen=control.dataset.mediaKind==='screen';
 const watching=(screen?watchedScreen:watchedCamera).has(control.dataset.mediaPeer);
 const label=screen?(watching?'Parar de assistir':'Assistir transmissão'):(watching?'Ocultar câmera':'Ver câmera');
 control.title=label;
 control.classList.toggle('is-watching',watching);
 control.replaceChildren(iconSvg(watching?'eyeOff':'eye'),el('span','',label));
}
function addParticipantVideoControls(host,p){
 for(const kind of ['screen','camera']){
  if(!p[kind])continue;
  const control=button('secondary watch-media participant-video-control','',()=>{
   const active=voiceRoom()?.participants.find(member=>member.id===p.id);
   if(!active?.[kind])return;
   const watched=kind==='screen'?watchedScreen:watchedCamera;
   chooseWatch(p.id,kind,!watched.has(p.id));
  });
  control.dataset.mediaKind=kind;
  control.dataset.mediaPeer=p.id;
  paintParticipantVideo(control);
  host.append(control);
 }
}
function participantStatus(p){
 const status=el('div','participant-media-status');
 const item=(name,icon,active)=>{
  const badge=el('span','participant-media-badge'+(active?' is-active':''));
  badge.append(iconSvg(icon),el('span','',name));
  return badge;
 };
 status.append(item(p.muted?'Microfone desligado':'Microfone ligado',p.muted?'micOff':'mic',!p.muted),
  item(p.camera?'Câmera ligada':'Câmera desligada',p.camera?'video':'videoOff',p.camera));
 if(p.screen)status.append(item('Transmitindo','screen',true));
 return status;
}
function renderVoice(c,g,changed){
 const content=$('content'),inCall=voice?.channel===c.id;
 let stage=$('voice-stage');
 if(changed||!stage){
  const hero=el('div','voice-hero'),heading=el('div');
  heading.append(el('h2','',c.name),el('p','','Converse com seus amigos e assista às transmissões.'));
  hero.append(heading,el('div','voice-buttons'));
  stage=el('div','stage');stage.id='voice-stage';
  content.replaceChildren(hero,stage);
 }
 const actions=content.querySelector('.voice-buttons');
 actions.replaceChildren();
 if(!inCall){
  const join=button('primary',joining?'Conectando…':'Entrar na chamada',safe(()=>joinVoice(g.id,c.id)));
  const listen=button('secondary','Entrar só para ouvir',safe(()=>joinVoice(g.id,c.id,true)));
  join.disabled=listen.disabled=joining;
  actions.append(join,listen);
 }else actions.append(el('span','eyebrow',reconnecting?'RECONECTANDO…':'CONECTADO'));
 if(c.owner===state.me.id||g.owner===state.me.id){
  const remove=button('icon-button','',()=>modal('Excluir canal','Esta ação remove o canal para todos os membros.',[],'Excluir',async()=>{
   const r=await api('delete-channel',{group:g.id,channel:c.id});
   setState(r.state);
  }),'Excluir canal');
  remove.setAttribute('aria-label','Excluir canal');
  remove.append(iconSvg('more'));
  actions.append(remove);
 }
 if(inCall)for(const p of c.participants){let changedWatch=false;if(!p.screen&&watchedScreen.delete(p.id))changedWatch=true;if(!p.camera&&watchedCamera.delete(p.id))changedWatch=true;if(changedWatch){sendWatch(p.id);const peer=peers.get(p.id);if(peer)applyRemoteVolume(peer,p.id);}}const streams=c.participants.filter(p=>p.screen&&(p.id===client||watchedScreen.has(p.id))&&inCall);const wanted=new Set(streams.map(p=>p.id));for(const card of [...stage.querySelectorAll('.stream-card')])if(!wanted.has(card.dataset.peer))card.remove();for(const p of streams){let card=[...stage.querySelectorAll('.stream-card')].find(x=>x.dataset.peer===p.id);if(!card){card=el('div','stream-card');card.dataset.peer=p.id;const header=el('header');header.append(el('span','',p.name+' · compartilhando tela'),el('span','live','AO VIVO'));const video=el('video');video.autoplay=true;video.playsInline=true;video.muted=true;video.controls=p.id===client;if(p.id!==client){addStreamVolumeControl(header,p);}const full=button('icon-button stream-fullscreen','',safe(()=>toggleStreamFullscreen(card)),'Tela cheia');full.append(fullscreenGlyph());full.setAttribute('aria-label','Tela cheia');header.append(full);const player=el('div','stream-player');player.append(video);if(p.id!==client){const notice=el('p','stream-recovery');notice.hidden=true;notice.setAttribute('role','status');player.append(notice);addQualityControl(player,card,video,p.id);}card.append(header,player);stage.insertBefore(card,stage.querySelector('.people-grid'));}const v=card.querySelector('video'),media=p.id===client?screen:remoteVideoStream(p.id,'video');if(v.srcObject!== (media||null)){v.srcObject=media||null;if(media&&v!==streamViewer?.source)v.play().catch(()=>{});}}
 let grid=stage.querySelector('.people-grid');
 if(!grid){grid=el('div','people-grid');stage.append(grid);}
 let preview=stage.querySelector('.local-capture');
 if(inCall&&screen){
  if(!preview){
   preview=el('details','local-capture');
   preview.open=true;
   const video=el('video');video.muted=true;video.playsInline=true;video.autoplay=true;
   preview.append(el('summary','','Sua tela • Ao vivo'),video);
   stage.prepend(preview);
  }
  const video=preview.querySelector('video');
  if(video.srcObject!==screen){video.srcObject=screen;video.play().catch(()=>{});}
 }else if(preview){preview.querySelector('video').srcObject=null;preview.remove();}
 const signature=JSON.stringify([inCall,c.participants,[...watchedScreen],[...watchedCamera]]);
 if(grid.dataset.signature===signature){
  for(const tile of grid.querySelectorAll('.person-card[data-voice-peer]')){
   const video=tile.querySelector('.camera-video');
   if(!video)continue;
   const media=tile.dataset.voicePeer===client?camera:remoteVideoStream(tile.dataset.voicePeer,'camera');
   if(video.srcObject!==(media||null)){
    video.srcObject=media||null;
    if(media)video.play().catch(()=>{});
   }
  }
  paintSpeaking();
  return;
 }
 grid.dataset.signature=signature;
 grid.replaceChildren();
 for(const p of c.participants){
  const card=el('div','person-card'),member={...p,id:p.user,online:true};
  const self=p.id===client;
  card.dataset.voicePeer=p.id;
  const profile=button('participant-profile','',()=>showMember(member));
  profile.append(avatar(p.name,false,false,p.avatar),el('strong','',p.name+(self?' (você)':'')));
  bindUserContext(profile,member);
  if(p.camera&&inCall&&(self||watchedCamera.has(p.id))){
   const video=el('video','camera-video');
   video.autoplay=true;video.playsInline=true;video.muted=true;
   video.srcObject=self?camera:remoteVideoStream(p.id,'camera');
   card.append(video);
   if(video.srcObject)video.play().catch(()=>{});
  }
  card.append(profile,participantStatus(p));
  if(inCall&&!self){
   const controls=el('div','participant-card-actions');
   controls.append(participantMuteControl(p,p.user,true));
   addParticipantVideoControls(controls,p);
   card.append(controls);
  }
  grid.append(card);
 }
 if(!c.participants.length)grid.append(el('p','empty','Ninguém está nesta sala ainda. Seja o primeiro!'));
}
function renderDock(){const v=voiceRoom();$('call-dock').hidden=!voice;$('voice-status').hidden=!voice;if(voice){$('dock-title').textContent=v?.name||'Chamada';$('dock-sub').textContent=reconnecting?'Reconectando automaticamente…':'Voz conectada';$('voice-status').replaceChildren(el('strong','',reconnecting?'● Reconectando…':'● Voz conectada'),el('small','',v?.name||''));}$('mute').classList.toggle('off',muted);$('deafen').classList.toggle('off',deaf);$('share').classList.toggle('on',!!screen);$('share').querySelector('span').textContent=screen?'Parar tela':'Transmitir';$('profile-mic').hidden=!voice;$('profile-mic').classList.toggle('off',muted);$('profile-mic').title=muted?'Ativar microfone':'Desativar microfone';$('camera').classList.toggle('on',!!camera);$('camera').setAttribute('aria-pressed',String(!!camera));$('camera').querySelector('span').textContent=camera?'Desligar câmera':'Câmera';updateCallIcons();paintSpeaking();}
function micConstraints(){
 const device=voicePrefs.inputDevice;
 return {audio:{echoCancellation:true,noiseSuppression:voicePrefs.noiseSuppression!==false,
  autoGainControl:false,...(device?{deviceId:{exact:device}}:{})},video:false};
}
async function acquireMicrophone(){
 if(!navigator.mediaDevices?.getUserMedia)throw new DOMException('Microfone indisponível','NotSupportedError');
 const stream=await navigator.mediaDevices.getUserMedia(micConstraints());
 if(!stream.getAudioTracks().some(t=>t.readyState==='live')){
  stream.getTracks().forEach(t=>t.stop());
  throw new DOMException('Microfone indisponível','NotReadableError');
 }
 return stream;
}
async function joinVoice(groupId,channelId,listenOnly=false){
 if(joining||voice?.channel===channelId)return;
 if(!ready)throw Error('Aguarde a conexão em tempo real.');
 joining=true;render();
 // Create and resume from the click while activation is still available.
 const receiveContext=openCallAudioContext();
 const inputContext=listenOnly?null:openCallAudioContext();
 try{
  if(leaveInFlight)await leaveInFlight;
  if(voice)await leaveVoice();
  remoteAudioContext=receiveContext;
  muted=true;deaf=false;
  if(!listenOnly){
   try{
    mic=await acquireMicrophone();
    setupMic(inputContext);
    muted=false;applyMicGate();
   }catch(error){
    console.warn('Microfone indisponível',error);
    stopMicrophone();
    listenOnly=true;
   }
  }
  await iceConfigRequest;
  const call=newConnectionId();
  const target={group:groupId,channel:channelId,call};
  voice=target;lastCall=call;
  const result=await api('voice',{group:groupId,channel:channelId,client,muted,call});
  if(voice!==target)return;
  setState(result.state);
  if(reconnecting)return;
  playEffect('join');
  toast(listenOnly?'Você entrou para ouvir. Use Ativar microfone quando quiser falar.':'Você entrou na chamada.');
 }catch(error){
  if(receiveContext&&remoteAudioContext!==receiveContext&&receiveContext.state!=='closed')receiveContext.close().catch(()=>{});
  cleanupVoice();
  throw error;
 }finally{
  if(inputContext&&micContext!==inputContext&&inputContext.state!=='closed')inputContext.close().catch(()=>{});
  joining=false;render();scheduleResume();
 }
}function cleanupVoice(){voice=null;window.voxoraShare.stop();micRecovery=null;remoteAudioContext?.close().catch(()=>{});remoteAudioContext=null;watchedScreen.clear();watchedCamera.clear();speakingPeers.clear();camera?.getTracks().forEach(t=>{t.onended=null;t.stop();});camera=null;callSoundRoster=null;voice=null;reconnecting=false;reconnectEpoch++;clearTimeout(reconnectTimer);reconnectTimer=null;for(const p of peers.values())for(const entry of p.audioOutput||[])disconnectRemoteAudio(entry);disposeMic();watchQuality.clear();watchFps.clear();qualityFeedback.clear();actualFps.clear();for(const p of peers.values()){clearTimeout(p.restartTimer);p.pc.close();}peers.clear();remote.clear();$('remote-audio').replaceChildren();mic?.getTracks().forEach(t=>t.stop());screen?.getTracks().forEach(t=>{t.onended=null;t.stop();});mic=screen=null;muted=deaf=false;}
async function leaveVoice(){if(!voice)return;const {call}=voice;playEffect('leave');cleanupVoice();render();const task=(async()=>{if(resumeInFlight)await resumeInFlight;if(ready&&!voice){try{const r=await api('voice',{client,call});if(!voice)setState(r.state);}catch(e){if(ready)throw e;}}})();leaveInFlight=task;try{await task;}finally{if(leaveInFlight===task)leaveInFlight=null;}}
const mediaSlots=['voice','screen','screenAudio','camera'];
const iceRestartLimit=2;
function activePeer(p){return peers.get(p.id)===p&&p.pc.signalingState!=='closed';}
async function setTracks(p){
 const tracks=[
  processedMic?.getAudioTracks()[0],
  p.wantScreen?screen?.getVideoTracks()[0]:null,
  p.wantScreen?screen?.getAudioTracks()[0]:null,
  p.wantCamera?camera?.getVideoTracks()[0]:null,
 ];
 for(const [index,t] of p.pc.getTransceivers().entries()){
  if(index>=mediaSlots.length)break;
  if(t.direction!=='sendrecv')t.direction='sendrecv';
  const track=tracks[index]?.readyState==='live'?tracks[index]:null;
  if(t.sender.track!==track){await t.sender.replaceTrack(track);if(index===1){p.adaptation=null;p.adaptiveQuality='auto';p.adaptationTrack=track;p.encodeSample=null;p.encodeSummary=null;p.qualityRevision=(p.qualityRevision||0)+1;}}
 }
 await applyVideoQuality(p);
}
function sendSignal(to,signal){return api('signal',{client,call:voice?.call,to,signal});}
function enqueuePeer(p,action){
 p.queue=p.queue.then(()=>{if(activePeer(p))return action();}).catch(error=>{
  if(activePeer(p)){
   console.warn('Mídia WebRTC',error);
   if(error.name==='InvalidModificationError')toast('O navegador recusou uma mudança na mídia. Reative a câmera ou a transmissão.',true);
  }
 });
 return p.queue;
}
async function offerPeer(p,restart=false){
 const {pc,id}=p;
 if(pc.signalingState!=='stable')return;
 await setTracks(p);
 await pc.setLocalDescription(await pc.createOffer({iceRestart:restart}));
 if(activePeer(p)){
  p.offerId=crypto.randomUUID?.()||String(performance.now());
  await sendSignal(id,{description:pc.localDescription.toJSON(),offerId:p.offerId});
  scheduleIceRecovery(p,8500);
 }
}
function scheduleIceRecovery(p,delay){
 if(!activePeer(p)||p.restartTimer||p.restartAttempts>=iceRestartLimit)return;
 p.restartTimer=setTimeout(()=>{
  p.restartTimer=null;
  if(!activePeer(p)||reconnecting||!ready)return;
  if(p.pc.connectionState==='connected')return;
  p.restartAttempts++;
  if(client<p.id)enqueuePeer(p,async()=>{
   if(p.pc.signalingState==='have-local-offer')await p.pc.setLocalDescription({type:'rollback'});
   await offerPeer(p,true);
  });
  else sendSignal(p.id,{restartIce:true}).catch(()=>{});
  if(p.restartAttempts<iceRestartLimit)scheduleIceRecovery(p,6500);
  else p.restartTimer=setTimeout(()=>{
   p.restartTimer=null;
   if(activePeer(p)&&p.pc.connectionState!=='connected')toast('Não foi possível recuperar a mídia. Tente sair e entrar na chamada. Em redes restritas, pode ser necessário TURN.',true);
  },6500);
 },delay);
}
function requestMediaRecovery(p){
 if(client>p.id){sendSignal(p.id,{recoverMedia:true}).catch(()=>{});return;}
 enqueuePeer(p,()=>offerPeer(p,true));
}
function bindRemoteTrack(p,media,{track,transceiver}){
 const index=p.pc.getTransceivers().indexOf(transceiver),slot=mediaSlots[index];
 if(!slot||track.kind!==(['voice','screenAudio'].includes(slot)?'audio':'video'))return;
 p.receivers[slot]=transceiver.receiver;
 const audioIndex=slot==='voice'?0:slot==='screenAudio'?1:-1;
 const stream=audioIndex<0?(slot==='camera'?media.camera:media.video):media.audio[audioIndex];
 for(const previous of stream.getTracks())if(previous!==track)stream.removeTrack(previous);
 if(!stream.getTracks().includes(track))stream.addTrack(track);
 const audio=audioIndex<0?null:p.audioOutput[audioIndex].a;
 if(audio&&audio.srcObject!==stream)audio.srcObject=stream;
 const refresh=()=>{
  if(!activePeer(p))return;
  if(audioIndex>=0)playRemoteAudio(p.audioOutput[audioIndex]);
  else{
   render();
   for(const video of document.querySelectorAll('video')){
    if(video.srcObject===stream&&video.dataset.userPaused!=='true')video.play().catch(()=>{});
   }
  }
 };
 track.addEventListener('unmute',refresh);
 track.addEventListener('ended',()=>{
  stream.removeTrack(track);
  if(audio&&!stream.getTracks().length){
   audio.srcObject=null;
   disconnectRemoteAudio(p.audioOutput[audioIndex]);
  }
  if(activePeer(p))render();
 });
 if(audio&&remoteAudioContext&&(slot==='voice'||!nativeAudioVolume)){
  const entry=p.audioOutput[audioIndex];
  disconnectRemoteAudio(entry);
  try{
   entry.source=remoteAudioContext.createMediaStreamSource(stream);
   if(slot==='voice'){
    entry.speechAnalyser=remoteAudioContext.createAnalyser();
    entry.speechAnalyser.fftSize=512;
    entry.source.connect(entry.speechAnalyser);
   }
   if(!nativeAudioVolume){
    entry.gain=remoteAudioContext.createGain();
    entry.gain.gain.value=0;
    entry.source.connect(entry.gain).connect(remoteAudioContext.destination);
   }
  }catch(error){
   disconnectRemoteAudio(entry);
   console.warn('Processamento de áudio remoto indisponível',error);
  }
  applyRemoteVolume(p,p.id);
 }
 refresh();
}
function createPeer(id,init){
 if(peers.has(id))return peers.get(id);
 const pc=new RTCPeerConnection(ice);
 const p={id,pc,pending:[],queue:Promise.resolve(),videoQuality:'auto',videoFps:'auto',
  wantScreen:false,wantCamera:false,audioOutput:[],receivers:{},restartAttempts:0,restartTimer:null,lastScreenFrame:performance.now(),screenAttempts:0};
 peers.set(id,p);
 const media={video:new MediaStream(),camera:new MediaStream(),audio:[new MediaStream(),new MediaStream()]};
 remote.set(id,media);
 p.audioOutput=media.audio.map((_,index)=>{
  const a=el('audio');a.autoplay=true;a.playsInline=true;a.muted=true;
  a.dataset.peer=id;a.dataset.audioKind=index===0?'voice':'screen';
  $('remote-audio').append(a);
  return {a};
 });
 applyRemoteVolume(p,id);
 pc.onicecandidate=({candidate})=>{
  if(candidate&&activePeer(p))sendSignal(id,{candidate:candidate.toJSON()}).catch(()=>{});
 };
 pc.ontrack=event=>bindRemoteTrack(p,media,event);
 pc.onconnectionstatechange=()=>{
  if(!activePeer(p))return;
  if(pc.connectionState==='connected'){
   clearTimeout(p.restartTimer);p.restartTimer=null;
   sendWatch(id);
   if(watchQuality.has(id)||watchFps.has(id))requestVideoSettings(id);
  }else if(pc.connectionState==='failed'||pc.connectionState==='disconnected'){
   scheduleIceRecovery(p,pc.connectionState==='failed'?200:2500);
  }
 };
 if(init){
  for(const kind of ['audio','video','audio','video'])pc.addTransceiver(kind,{direction:'sendrecv'});
  enqueuePeer(p,()=>offerPeer(p));
 }
 return p;
}
function removePeer(id){watchedScreen.delete(id);watchedCamera.delete(id);speakingPeers.delete(id);const p=peers.get(id);for(const entry of p?.audioOutput||[])disconnectRemoteAudio(entry);watchQuality.delete(id);watchFps.delete(id);qualityFeedback.delete(id);actualFps.delete(id);clearTimeout(p?.restartTimer);p?.pc.close();peers.delete(id);remote.delete(id);for(const a of [...$('remote-audio').children])if(a.dataset.peer===id)a.remove();}
function syncPeers(){if(!voice)return;const ids=new Set((voiceRoom()?.participants||[]).filter(p=>p.id!==client).map(p=>p.id));for(const id of peers.keys())if(!ids.has(id))removePeer(id);for(const id of ids)if(client<id&&!peers.has(id))createPeer(id,true);}
function remoteIceFragments(description){
 return new Set((description?.sdp||'').match(/^a=ice-ufrag:[^\r\n]+/gm)?.map(line=>line.slice(12))||[]);
}
async function addRemoteCandidate(p,candidate){
 const fragments=remoteIceFragments(p.pc.remoteDescription);
 if(!p.pc.remoteDescription||(candidate.usernameFragment&&!fragments.has(candidate.usernameFragment))){
  if(p.pending.length<128)p.pending.push(candidate);
  return;
 }
 await p.pc.addIceCandidate(candidate);
}
function receive({from,signal}){
 if(!voice||from===client)return;
 let p=peers.get(from);
 if(!p){
  if(!signal.candidate&&signal.description?.type!=='offer')return;
  p=createPeer(from,client<from);
 }
 enqueuePeer(p,async()=>{
  const {pc}=p;
  if(signal.watchMedia&&typeof signal.watchMedia==='object'){
   p.wantScreen=signal.watchMedia.screen===true;
   p.wantCamera=signal.watchMedia.camera===true;
   if(pc.remoteDescription&&pc.signalingState==='stable')await setTracks(p);
  }else if(signal.recoverMedia===true&&client<from){
   if(p.wantScreen&&screen&&performance.now()-(p.lastRecoveryRequest||-Infinity)>6000){
    p.lastRecoveryRequest=performance.now();
    await offerPeer(p,true);
   }
  }else if(signal.restartIce===true&&client<from){
   if(pc.connectionState!=='connected')scheduleIceRecovery(p,0);
  }else if(Object.hasOwn(qualityProfiles,signal.videoQuality)){
   p.qualityRevision=(p.qualityRevision||0)+1;
   p.adaptation=null;p.adaptiveQuality='auto';
   p.videoQuality=signal.videoQuality;
   p.videoFps=fpsOptions.includes(signal.videoFps)?signal.videoFps:'auto';
   const applied=await applyVideoQuality(p);
   await sendSignal(from,{videoQualityAck:p.videoQuality,videoFpsAck:p.videoFps,applied});
  }else if(Object.hasOwn(qualityProfiles,signal.videoQualityAck)){
   if(signal.videoQualityAck===(watchQuality.get(from)||'auto')&&(signal.videoFpsAck||'auto')===(watchFps.get(from)||'auto')){
    qualityFeedback.set(from,signal.applied?'Limite solicitado · sujeito à captura e rede':'Ajuste indisponível neste navegador');
    refreshQualityInfo(from);
   }
  }else if(signal.description){
   const {type}=signal.description;
   if((type==='offer'&&client<from)||(type==='answer'&&(pc.signalingState!=='have-local-offer'||(signal.offerId&&signal.offerId!==p.offerId)))||!['offer','answer'].includes(type))return;
   await pc.setRemoteDescription(signal.description);
   const candidates=p.pending.splice(0);
   for(const candidate of candidates)await addRemoteCandidate(p,candidate).catch(error=>console.warn('Candidato ICE',error));
   if(type==='offer'){
    await setTracks(p);
    await pc.setLocalDescription(await pc.createAnswer());
    await sendSignal(from,{description:pc.localDescription.toJSON(),offerId:signal.offerId});
    scheduleIceRecovery(p,8500);
   }
   await setTracks(p);
  }else if(signal.candidate){
   await addRemoteCandidate(p,signal.candidate);
  }
 });
}
async function updateTracks(){
 await Promise.all([...peers.values()].map(p=>enqueuePeer(p,()=>setTracks(p))));
}
async function status(){
 const target=voice;
 if(!target||!ready||reconnecting)return;
 try{
  const r=await api('status',{client,call:target.call,muted,screen:!!screen,camera:!!camera});
  if(voice===target)setState(r.state);
 }catch(e){
  if(voice!==target)return;
  if(e.code==='CALL_DISPLACED'){showCallDisplaced(target.call);return;}
  throw e;
 }
}
function stopMicrophone(){
 const input=mic;
 mic=null;
 disposeMic();
 input?.getTracks().forEach(track=>track.stop());
}
async function recoverListenerMic(){
 if(micRecovery||!voice||reconnecting||!ready)return;
 const target=voice,token={};
 micRecovery=token;
 let acquired;
 const context=openCallAudioContext();
 const valid=()=>voice===target&&micRecovery===token&&!reconnecting&&ready;
 try{
  acquired=await acquireMicrophone();
  if(!valid())return;
  stopMicrophone();
  mic=acquired;
  setupMic(context);
  await updateTracks();
  if(!valid())return;
  muted=false;applyMicGate();renderDock();await status();
  if(valid()){playEffect('unmute');toast('Microfone ativado.');}
 }catch(error){
  if(voice===target&&micRecovery===token){
   muted=true;
   if(mic===acquired){stopMicrophone();await updateTracks();}
   renderDock();await status().catch(()=>{});
   toast('Microfone indisponível. Confira a permissão e o dispositivo selecionado.',true);
  }
 }finally{
  if(mic!==acquired)acquired?.getTracks().forEach(track=>track.stop());
  if(context&&micContext!==context&&context.state!=='closed')context.close().catch(()=>{});
  if(micRecovery===token)micRecovery=null;
 }
}
async function microphoneEnded(input){
 if(mic!==input)return;
 muted=true;
 stopMicrophone();
 await updateTracks();
 renderDock();
 await status().catch(()=>{});
 if(voice)toast('Microfone desconectado. Selecione outro dispositivo e clique em Ativar microfone.',true);
}
async function toggleMute(){if(!voice){toast('Entre em uma chamada primeiro.');return;}if(micRecovery)return;unlockCallAudio();if(!mic?.getAudioTracks().some(t=>t.readyState==='live')){await recoverListenerMic();return;}muted=!muted;playEffect(muted?'mute':'unmute');applyMicGate();renderDock();await status();}
async function stopScreen(){if(!screen)return;const old=screen;screen=null;window.voxoraShare.stop();for(const p of peers.values())p.wantScreen=false;playEffect('stop');old.getTracks().forEach(t=>{t.onended=null;t.stop();});await updateTracks();await status();render();}
function shareOptions() {
 if(!voice||screenPending)return;
 if(screen)return stopScreen();
 const target=voice, fields=[];
 function choice(label,source) {
  fields.push(button('secondary',label,safe(async()=>{
   $('modal').close();
   if(voice===target&&!screen)await toggleScreen(source);
  })));
 }
 const display=!!navigator.mediaDevices?.getDisplayMedia;
 if(window.voxoraShare.native())choice('Compartilhar tela do Android','android');
 if(display)choice('Escolher janela ou tela','display');
 if(!display&&!window.voxoraShare.native()){
  fields.push(el('p','','Para compartilhar outros apps no Android, instale o Voxora e autorize a captura na chamada.'));
  if(/Android/i.test(navigator.userAgent)){const link=$('android-download').cloneNode(true);link.removeAttribute('id');fields.push(link);}
 }
 if(navigator.mediaDevices?.getUserMedia){
  const list=el('select');list.setAttribute('aria-label','Fonte de vídeo');
  list.add(new Option('Câmera traseira, se disponível',''));
  fields.push(list);
  navigator.mediaDevices.enumerateDevices?.().then(devices=>{
   let n=0;
   for(const d of devices)if(d.kind==='videoinput'&&d.deviceId){
    n++;list.add(new Option(d.label||'Entrada de vídeo '+n,d.deviceId));
   }
  }).catch(()=>{});
  fields.push(button('secondary','Transmitir câmera ou placa USB',safe(async()=>{
   $('modal').close();
   if(voice===target&&!screen)await toggleScreen({device:list.value});
  })));
  fields.push(el('small','','A entrada de vídeo mostra a imagem da câmera ou placa, sem áudio do jogo. Confira a fonte antes de transmitir.'));
 }
 for(const [title,tip] of [
  ['PlayStation 5','No computador, abra o PS Remote Play e conecte o PS5. Se a janela permitir captura, escolha essa janela no Voxora.'],
  ['Xbox','No computador, abra o Xbox Remote Play e conecte seu console. Escolha a aba ou janela do jogo no Voxora, se disponível.']
 ]){
  const details=el('details');details.append(el('summary','',title),el('p','',tip+' Outra opção é conectar uma placa HDMI reconhecida como câmera USB e selecioná-la acima. Conteúdo protegido pode ficar preto.'));
  fields.push(details);
 }
 modal('Tela e consoles','Escolha o que os participantes poderão assistir.',fields,'Fechar',async()=>{});
}
$('sources').onclick=safe(shareOptions);
async function toggleScreen(source){
 if(!voice||screenPending)return;
 if(screen){await stopScreen();return;}
 if(reconnecting)throw Error('Aguarde a reconexão para transmitir.');
 if(source instanceof Event)source=null;
 if(!source){
  if(window.voxoraShare.native())source='android';
  else if(navigator.mediaDevices?.getDisplayMedia)source='display';
  else if(/VoxoraAndroid\//.test(navigator.userAgent))throw Error('A captura ainda não conectou. Reabra o Voxora e tente novamente.');
  else return shareOptions();
 }
 if(typeof source==='object'&&camera)throw Error('Desligue sua câmera antes de usar uma entrada de vídeo.');
 const current=voice,mode=streamMode();let stream;screenPending=true;try{if(source==='android'){
  toast('Autorize no Android e aguarde a primeira imagem.');
  stream=await window.voxoraShare.mobile(()=>{if(screen&&screen===stream)stopScreen().catch(e=>toast(e.message,true));});
 }else if(typeof source==='object'){
  stream=await navigator.mediaDevices.getUserMedia({audio:false,video:{...(source.device?{deviceId:{exact:source.device}}:{facingMode:{ideal:'environment'}}),width:{ideal:1280},height:{ideal:720},frameRate:{ideal:30}}});
 }else stream=await navigator.mediaDevices.getDisplayMedia({video:window.voxoraStreamPerformance.captureConstraints(mode),audio:{restrictOwnAudio:true}});}catch(e){if(e.name==='NotAllowedError'||e.name==='AbortError'){toast('Compartilhamento cancelado ou não autorizado.');return;}if(e.name==='NotSupportedError'||/not supported/i.test(e.message))throw Error('Esta fonte não permite captura. Confira as opções em Tela e consoles.');throw e;}finally{screenPending=false;}if(voice!==current||reconnecting||stream.getVideoTracks()[0]?.readyState!=='live'){window.voxoraShare.stop();stream.getTracks().forEach(t=>t.stop());return;}screen=stream;if(source!=='android')captureSessions.set(stream.getVideoTracks()[0],{mode,rate:60,busy:false,retryAfter:0});playEffect('share');try{screen.getVideoTracks()[0].contentHint='motion';}catch{}screen.getVideoTracks()[0].onended=()=>{if(screen===stream)stopScreen().catch(e=>toast(e.message,true));};await updateTracks();await status();render();if(!stream.getAudioTracks().length)toast('Transmissão iniciada sem áudio da fonte.');}
$('mute').onclick=$('profile-mic').onclick=safe(toggleMute);$('deafen').onclick=()=>{deaf=!deaf;playEffect(deaf?'deaf':'hear');for(const [id,p] of peers)applyRemoteVolume(p,id);renderDock();};$('share').onclick=safe(toggleScreen);$('camera').onclick=safe(toggleCamera);$('leave').onclick=safe(leaveVoice);window.addEventListener('pagehide',()=>{es?.close();cleanupVoice();});

// Profile, account and device-local voice preferences.
let settingsPage=null,settingsRendered=null,voicePrefs={volume:100,sensitivity:65,mode:'auto',key:'KeyV'},pttHeld=false,processedMic=null,micContext=null,micGain=null,micGate=null,micAnalyser=null,micTimer=null,lastLevel=0,lastSpeech=0;
let userContext = null, userProfileCard = null, userProfileTrigger = null;

function profileAction(label, icon, run, style = 'secondary') {
 const control = button(style + ' user-profile-action', label, safe(run), label);
 control.prepend(iconSvg(icon));
 return control;
}

function profileDetails(member) {
 if (member.id === state.me.id) return state.me;
 for (const group of state.groups) {
  const available = group.members.find(user => user.id === member.id);
  if (available) return {...available, ...member};
 }
 return member;
}

function profileOptions(host, member, close, reposition = () => {}) {
 const active = () => host.isConnected && (host.closest('dialog')?.open ?? true);
 socialInterface.profileActions(member, close).then(actions => {
  if (!active()) return;
  const media = host.querySelector('.user-profile-media');
  if (media) media.before(...actions);
  else host.append(...actions);
  reposition();
 }).catch(error => { if (active()) toast(error.message, true); });
 const participant = voiceRoom()?.participants.find(item => item.user === member.id);
 if (participant && participant.id !== client && member.id !== state.me.id) {
  const controls = el('section', 'user-profile-media');
  controls.setAttribute('aria-label', 'Controles locais da chamada');
  addParticipantAudioControls(controls, participant, member.id);
  addParticipantVideoControls(controls, participant);
  host.append(controls);
 }
 if (!voice || reconnecting || !ready || member.id === state.me.id) return;
 const call = voice;
 const query = new URLSearchParams({client, group:call.group, channel:call.channel, target:member.id});
 api('call-invite?' + query).then(({available}) => {
  if (!available || voice !== call || reconnecting || !active()) return;
  host.prepend(profileAction('Convidar para chamada', 'phoneIncoming', async () => {
   if (voice !== call || reconnecting) return;
   await inviteMemberToCall(member);
   close();
  }, 'primary'));
  reposition();
 }).catch(() => {});
}

function closeUserContext(restoreFocus = false) {
 if (!userContext) return;
 const {menu, trigger} = userContext;
 userContext = null;
 menu.remove();
 if (restoreFocus && trigger.isConnected) trigger.focus({preventScroll:true});
}

document.addEventListener('pointerdown', event => {
 if (userContext && !userContext.menu.contains(event.target)) closeUserContext();
});
document.addEventListener('keydown', event => {
 if (!userContext || event.key !== 'Escape') return;
 event.preventDefault();
 event.stopPropagation();
 closeUserContext(true);
}, true);
window.addEventListener('resize', () => closeUserContext());

function showUserContext(member, trigger, x, y, focus) {
 closeUserContext();
 const menu = el('div', 'member-volume-menu user-context-menu');
 menu.id = 'user-context-menu';
 menu.setAttribute('role', 'dialog');
 menu.setAttribute('aria-label', 'Ações de ' + member.name);
 const actions = el('div', 'user-profile-actions');
 actions.append(profileAction('Ver perfil', 'user', () => showMember(member, trigger)));
 menu.append(el('strong', 'user-context-heading', member.name), actions);
 document.body.append(menu);
 userContext = {menu, trigger};
 const position = () => {
  const viewport = window.visualViewport;
  const left = (viewport?.offsetLeft || 0) + 8;
  const top = (viewport?.offsetTop || 0) + 8;
  const width = (viewport?.width || innerWidth) - 16;
  const height = (viewport?.height || innerHeight) - 16;
  menu.style.maxWidth = width + 'px';
  menu.style.maxHeight = height + 'px';
  menu.style.left = Math.max(left, Math.min(x, left + width - menu.offsetWidth)) + 'px';
  menu.style.top = Math.max(top, Math.min(y, top + height - menu.offsetHeight)) + 'px';
 };
 profileOptions(actions, profileDetails(member), () => closeUserContext(true), position);
 position();
 if (focus) menu.querySelector('button').focus({preventScroll:true});
}

function bindUserContext(trigger, member) {
 if (!member?.id) return trigger;
 trigger.classList.add('user-profile-trigger');
 trigger.setAttribute('aria-haspopup', 'dialog');
 trigger.title ||= 'Abrir perfil de ' + member.name;
 let press, holdTimer, suppressClickUntil = 0;
 const cancelHold = () => {
  clearTimeout(holdTimer);
  press = null;
  if (suppressClickUntil === Infinity) suppressClickUntil = performance.now() + 700;
 };
 trigger.onclick = event => {
  if (performance.now() < suppressClickUntil) {
   event.preventDefault();
   suppressClickUntil = 0;
   return;
  }
  showMember(member, trigger);
 };
 trigger.addEventListener('contextmenu', event => {
  event.preventDefault();
  const touch = event.pointerType === 'touch' || !!press;
  clearTimeout(holdTimer);
  if (touch && press) {
   if (suppressClickUntil === Infinity) return;
   suppressClickUntil = Infinity;
  } else if (touch) suppressClickUntil = performance.now() + 700;
  const rect = trigger.getBoundingClientRect();
  showUserContext(member, trigger, event.clientX || rect.left, event.clientY || rect.bottom, !touch);
 });
 trigger.addEventListener('keydown', event => {
  if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
  event.preventDefault();
  const rect = trigger.getBoundingClientRect();
  showUserContext(member, trigger, rect.left, rect.bottom, true);
 });
 trigger.addEventListener('pointerdown', event => {
  if (event.pointerType !== 'touch' || !event.isPrimary || event.button !== 0) return;
  cancelHold();
  suppressClickUntil = 0;
  press = {id:event.pointerId, x:event.clientX, y:event.clientY};
  holdTimer = setTimeout(() => {
   if (!press || !trigger.isConnected) return;
   suppressClickUntil = Infinity;
   showUserContext(member, trigger, press.x, press.y, false);
  }, 550);
 });
 trigger.addEventListener('pointermove', event => {
  if (press?.id === event.pointerId && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 12) cancelHold();
 });
 for (const name of ['pointerup', 'pointercancel', 'pointerleave', 'lostpointercapture']) {
  trigger.addEventListener(name, event => { if (press?.id === event.pointerId) cancelHold(); });
 }
 return trigger;
}

function showMember(member, trigger = document.activeElement) {
 if (!state || !member?.id) return;
 closeUserContext();
 member = profileDetails(member);
 if (!userProfileCard) {
  userProfileCard = el('dialog', 'user-profile-card');
  userProfileCard.id = 'user-profile-card';
  userProfileCard.setAttribute('aria-labelledby', 'user-profile-name');
  userProfileCard.addEventListener('click', event => {
   if (event.target !== userProfileCard) return;
   const box = userProfileCard.getBoundingClientRect();
   if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) {
    userProfileCard.close();
   }
  });
  userProfileCard.addEventListener('close', () => {
   if (userProfileTrigger?.isConnected) userProfileTrigger.focus({preventScroll:true});
   userProfileTrigger = null;
  });
  document.body.append(userProfileCard);
 }
 userProfileTrigger = trigger;
 const hero = el('header', 'user-profile-hero');
 const picture = avatar(member.name, false, member.online, member.avatar);
 const identity = el('div', 'user-profile-identity');
 const name = el('h2', '', member.name);
 name.id = 'user-profile-name';
 identity.append(name);
 if (member.username) identity.append(el('p', 'user-profile-handle', '@' + member.username));
 if (member.id === state.me.id || typeof member.online === 'boolean') {
  const status = member.id === state.me.id ? 'Você' : member.online ? 'Online' : 'Offline';
  identity.append(el('span', 'user-profile-presence' + (member.online ? ' online' : ''), status));
 }
 const close = button('icon-button user-profile-close', '', () => userProfileCard.close(), 'Fechar perfil');
 close.setAttribute('aria-label', 'Fechar perfil');
 close.append(iconSvg('x'));
 hero.append(picture, identity, close);
 const actions = el('section', 'user-profile-actions');
 actions.setAttribute('aria-label', 'Ações do perfil');
 userProfileCard.replaceChildren(hero);
 if (member.bio) userProfileCard.append(el('p', 'user-profile-bio', member.bio));
 userProfileCard.append(actions);
 if (!userProfileCard.open) userProfileCard.showModal();
 profileOptions(actions, member, () => userProfileCard.close());
 close.focus();
}
function paintAvatar(node,name,photo){node.textContent=initials(name);if(photo){const img=el('img','avatar-image');img.src=photo;img.alt='';img.onerror=()=>img.remove();node.append(img);}}
let pitchNode=null;
function loadVoicePrefs(){try{const saved=JSON.parse(localStorage.getItem('voxora-voice-'+state.me.id)||'{}');voicePrefs={volume:Number.isFinite(saved.volume)?Math.max(0,Math.min(100,saved.volume)):100,sensitivity:Number.isFinite(saved.sensitivity)?Math.max(0,Math.min(100,saved.sensitivity)):65,mode:['auto','ptt','open'].includes(saved.mode)?saved.mode:'auto',inputDevice:typeof saved.inputDevice==='string'?saved.inputDevice:'',noiseSuppression:saved.noiseSuppression!==false,pitch:Number.isFinite(saved.pitch)?Math.max(-6,Math.min(6,saved.pitch)):0,key:/^(Key[A-Z]|Digit[0-9]|F[1-9]|F1[0-2])$/.test(saved.key)?saved.key:'KeyV'};}catch{}}
function saveVoicePrefs(){try{localStorage.setItem('voxora-voice-'+state.me.id,JSON.stringify(voicePrefs));}catch{}pttHeld=false;lastSpeech=0;applyMicGate();if(pitchNode)pitchNode.parameters.get('semitones').value=voicePrefs.pitch||0;}
function closeSettings(){if(settingsPage)viewKey='';settingsPage=null;settingsRendered=null;}
function openSettings(page){settingsPage=page;settingsRendered=null;$('profile-menu').open=false;$('app').classList.remove('show-sidebar','show-members');render();}
$('open-profile').onclick=$('settings-shortcut').onclick=()=>openSettings('profile');$('profile-settings').onclick=$('rail-settings').onclick=()=>openSettings('profile');$('open-account').onclick=()=>openSettings('account');$('open-voice').onclick=$('voice-settings').onclick=()=>openSettings('voice');
function settingsField(label,type,value,extra={}){const l=el('label','',label),i=el('input');i.type=type;i.value=value||'';Object.assign(i,extra);l.append(i);return [l,i];}
function settingForm(fn){const f=el('form','settings-form');f.onsubmit=safe(async e=>{e.preventDefault();const b=f.querySelector('button[type=submit]');b.disabled=true;try{await fn();}finally{b.disabled=false;}});return f;}
function submitButton(text){const b=el('button','primary',text);b.type='submit';return b;}
async function resizePhoto(file){if(!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>10*1024*1024)throw Error('Escolha JPG, PNG ou WebP de até 10 MB.');const url=URL.createObjectURL(file);try{const img=new Image();img.src=url;await img.decode();const canvas=document.createElement('canvas');canvas.width=canvas.height=256;const ctx=canvas.getContext('2d'),size=Math.min(img.width,img.height);ctx.fillStyle='#202430';ctx.fillRect(0,0,256,256);ctx.drawImage(img,(img.width-size)/2,(img.height-size)/2,size,size,0,0,256,256);return canvas.toDataURL('image/jpeg',.85);}finally{URL.revokeObjectURL(url);}}
function twoFactorPanel(card){
 const enabled=!!state.me.twoFactor;
 const section=el('section','settings-form');
 section.append(el('h2','','Autenticação em dois fatores'),el('p','settings-note',enabled?'Ativada. Guarde seus códigos de recuperação em local seguro.':'Use um aplicativo autenticador gratuito para proteger seu login.'));
 const [pwLabel,pw]=settingsField('Senha atual','password','',{required:true,autocomplete:'current-password',maxLength:128});
 const [codeLabel,code]=settingsField('Código de autenticação','text','',{required:true,autocomplete:'one-time-code',maxLength:32});
 const form=settingForm(async()=>{
 if(enabled){const r=await api('totp-disable',{currentPassword:pw.value,code:code.value});setState(r.state);settingsRendered=null;renderSettings();toast('Autenticação desativada.');return;}
 const r=await api('totp-start',{currentPassword:pw.value});
 const key=el('p','settings-note','No autenticador, adicione uma conta Voxora por chave de configuração, baseada em tempo: '+r.secret);
 const confirm=settingForm(async()=>{
 const result=await api('totp-confirm',{currentPassword:pw.value,code:code.value});pw.value='';code.value='';setState(result.state);
 const recovery=el('textarea');recovery.readOnly=true;recovery.rows=10;recovery.value=result.recovery.join('\n');
 section.replaceChildren(el('h2','','Guarde seus códigos de recuperação'),el('p','settings-note','Cada código funciona uma única vez. Copie e guarde fora do Voxora. Eles não serão mostrados novamente.'),recovery,button('secondary','Concluir',()=>{settingsRendered=null;renderSettings();}));
 });confirm.append(pwLabel,key,codeLabel,submitButton('Confirmar e ativar'));form.replaceWith(confirm);
 });form.append(pwLabel);if(enabled)form.append(codeLabel);form.append(submitButton(enabled?'Desativar proteção':'Configurar proteção'));section.append(form);card.append(section);
}
function renderSettings(){if(settingsRendered===settingsPage)return;settingsRendered=settingsPage;viewKey='settings';const root=el('div','settings-page'),header=el('div','settings-header');const back=button('secondary settings-back','Voltar',()=>{closeSettings();render();},'Voltar');setIcon(back,'arrowLeft');header.append(back,el('div','eyebrow','SEU ESPAÇO, DO SEU JEITO'),el('h1','','Configurações'));const tabs=el('nav','settings-tabs');for(const [key,label] of [['profile','Meu perfil'],['account','Minha conta'],['voice','Voz e vídeo'],['privacy','Privacidade'],['transmission','Transmissão'],['sounds','Sons'],['appearance','Aparência'],['system','Sistema']])tabs.append(button('secondary'+(settingsPage===key?' selected':''),label,()=>openSettings(key)));tabs.append(button('secondary account-logout','Sair da conta',()=>$('logout').click()));const layout=el('div','settings-layout');const card=el('section','settings-card');layout.append(tabs,card);root.append(header,layout);$('content').replaceChildren(root);$('content').scrollTop=0;
if(settingsPage==='sounds'){card.append(el('h2','','Sons'));const label=el('label','check-label'),check=el('input');check.type='checkbox';check.checked=localStorage.getItem('voxora-effects')!=='off';check.onchange=()=>{localStorage.setItem('voxora-effects',check.checked?'on':'off');if(check.checked)playEffect('join');};label.append(check,document.createTextNode('Ativar efeitos sonoros'));card.append(label);notificationSettings(card);
}else if(settingsPage==='privacy'){card.append(el('h2','','Privacidade'),el('p','settings-note','Gerencie suas credenciais em Minha conta. As permissões de câmera e microfone são controladas pelo navegador ou sistema operacional.'),button('secondary','Minha conta',()=>openSettings('account')));
}else if(settingsPage==='transmission'){card.append(el('h2','','Transmissão'),el('p','settings-note','Ajuste resolução e FPS no cartão da transmissão que estiver assistindo. O modo automático adapta a qualidade à conexão. Até 4K e 144 FPS, conforme hardware e rede.')); 
}else if(settingsPage==='appearance'){card.append(el('h2','','Aparência'),el('p','settings-note','Tema original do Voxora.'));const label=el('label','check-label'),check=el('input');check.type='checkbox';check.checked=localStorage.getItem('voxora-reduced-motion')==='on';check.onchange=()=>{localStorage.setItem('voxora-reduced-motion',check.checked?'on':'off');document.documentElement.classList.toggle('reduced-motion',check.checked);};label.append(check,document.createTextNode('Reduzir animações'));card.append(label);
}else if(settingsPage==='system'){card.append(el('h2','','Sistema'),el('p','settings-note','Voxora 1.6 · Site, PWA e aplicativo Windows. Inicialização automática ainda não disponível.'));
}else if(settingsPage==='profile'){card.append(el('h2','','Meu perfil'),el('p','settings-note','Personalize como os outros membros veem você.'));const preview=avatar(state.me.name,false,false,state.me.avatar);preview.classList.add('profile-preview');let photo;const upload=el('input');upload.type='file';upload.accept='image/jpeg,image/png,image/webp';upload.hidden=true;let pending=false;const actions=el('div','photo-actions');actions.append(button('secondary','Alterar foto',()=>upload.click()),button('secondary','Remover foto',()=>{photo=null;paintAvatar(preview,name.value,null);upload.value='';}));upload.onchange=safe(async()=>{if(!upload.files[0])return;pending=true;try{photo=await resizePhoto(upload.files[0]);paintAvatar(preview,name.value,photo);}finally{pending=false;}});const profilePhoto=el('div','photo-row');profilePhoto.append(preview,actions,upload);const [nameLabel,name]=settingsField('Nome de exibição','text',state.me.name,{required:true,minLength:2,maxLength:32,autocomplete:'nickname'});const bioLabel=el('label','','Sobre mim'),bio=el('textarea');bio.maxLength=160;bio.rows=3;bio.value=state.me.bio||'';bio.placeholder='Conte um pouco sobre você';bioLabel.append(bio);const f=settingForm(async()=>{if(pending)throw Error('Aguarde a leitura da foto.');const payload={name:name.value,bio:bio.value};if(photo!==undefined)payload.avatar=photo;const r=await api('profile',payload);setState(r.state);photo=undefined;paintAvatar(preview,state.me.name,state.me.avatar);toast('Perfil atualizado!');});f.append(profilePhoto,nameLabel,bioLabel,submitButton('Salvar perfil'));card.append(f);
}else if(settingsPage==='account'){card.append(el('h2','','Minha conta'),el('p','settings-note','Altere seu usuário de acesso ou senha. Por segurança, confirme sua senha atual.'));const [usernameLabel,username]=settingsField('Usuário de acesso','text',state.me.username,{required:true,minLength:3,maxLength:24,autocomplete:'username'}),[currentLabel,current]=settingsField('Senha atual','password','',{required:true,maxLength:128,autocomplete:'current-password'}),[newLabel,next]=settingsField('Nova senha (opcional)','password','',{minLength:8,maxLength:128,autocomplete:'new-password'}),[confirmLabel,confirm]=settingsField('Confirmar nova senha','password','',{maxLength:128,autocomplete:'new-password'});const [accountCodeLabel,accountCode]=settingsField('Código de autenticação ou recuperação','text','',{required:!!state.me.twoFactor,autocomplete:'one-time-code',maxLength:32});accountCodeLabel.hidden=!state.me.twoFactor;const f=settingForm(async()=>{if(next.value!==confirm.value)throw Error('As novas senhas não coincidem.');const r=await api('account',{username:username.value,currentPassword:current.value,newPassword:next.value,code:accountCode.value});current.value=next.value=confirm.value='';setState(r.state);toast('Conta atualizada!');});f.append(usernameLabel,currentLabel,newLabel,confirmLabel,accountCodeLabel,submitButton('Salvar alterações'));card.append(f,button('secondary','Desconectar outros dispositivos',()=>modal('Desconectar outros dispositivos?','As outras sessões serão encerradas. Este dispositivo continuará conectado.',[],'Desconectar',async()=>{const r=await api('revoke-other-sessions',{});setState(r.state);toast('Outras sessões encerradas.');})),button('secondary account-logout','Excluir minha conta',()=>{const [label,pw]=settingsField('Confirme sua senha','password','',{required:true,autocomplete:'current-password'});const [deleteCodeLabel,deleteCode]=settingsField('Código de autenticação ou recuperação','text','',{required:!!state.me.twoFactor,autocomplete:'one-time-code',maxLength:32});deleteCodeLabel.hidden=!state.me.twoFactor;modal('Excluir conta definitivamente?','Sua conta e foto serão removidas. Grupos existentes serão mantidos; mensagens antigas ficarão anônimas.',[label,deleteCodeLabel],'Excluir conta',async()=>{await api('delete-account',{currentPassword:pw.value,code:deleteCode.value});es?.close();cleanupVoice();state=null;location.reload();});}));twoFactorPanel(card);
}else{card.append(el('h2','','Voz e microfone'),el('p','settings-note','As configurações são salvas neste navegador e aplicadas durante a chamada.'));const form=el('div','settings-form');const modeLabel=el('label','','Modo de ativação'),mode=el('select');for(const [value,text] of [['auto','Automático — detecção de voz'],['ptt','Push-to-Talk — segurar tecla'],['open','Microfone sempre aberto']]){const opt=el('option','',text);opt.value=value;mode.append(opt);}mode.value=voicePrefs.mode;modeLabel.append(mode);const keyLabel=el('label','','Tecla para falar'),key=el('select');for(const value of [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map(x=>'Key'+x).concat([...Array(10).keys()].map(x=>'Digit'+x))){const o=el('option','',value.replace(/^(Key|Digit)/,''));o.value=value;key.append(o);}key.value=voicePrefs.key;keyLabel.append(key);keyLabel.hidden=mode.value!=='ptt';const range=(label,prop,max)=>{const l=el('label','range-field'),head=el('div','range-head'),out=el('output','',voicePrefs[prop]+'%'),input=el('input');head.append(el('span','',label),out);input.type='range';input.min='0';input.max=String(max);input.value=String(voicePrefs[prop]);input.oninput=()=>{voicePrefs[prop]=Number(input.value);out.textContent=input.value+'%';saveVoicePrefs();};l.append(head,input);return l;};const vol=range('Volume do microfone','volume',100),sens=range('Sensibilidade da ativação','sensitivity',100);sens.hidden=mode.value!=='auto';mode.onchange=()=>{voicePrefs.mode=mode.value;keyLabel.hidden=mode.value!=='ptt';sens.hidden=mode.value!=='auto';saveVoicePrefs();};key.onchange=()=>{voicePrefs.key=key.value;saveVoicePrefs();};const meter=el('meter');meter.id='mic-meter';meter.min=0;meter.max=1;meter.value=lastLevel;const meterLabel=el('label','','Nível de entrada (durante a chamada)');meterLabel.append(meter);const hint=el('p','settings-note','No modo automático, aumente a sensibilidade para captar sons mais baixos. No Push-to-Talk, mantenha a tecla pressionada com o site em foco.');form.append(modeLabel,keyLabel,vol,sens,meterLabel,hint);card.append(form);microphoneSettings(card);cameraSettings(card);streamSettings(card);}}
function microphoneSettings(parent){
 const label=el('label','','Microfone'),select=el('select'),def=el('option','','Microfone padrão');
 def.value='';select.append(def);label.append(select);parent.append(label);
 navigator.mediaDevices?.enumerateDevices().then(devices=>{
  for(const d of devices.filter(x=>x.kind==='audioinput'&&x.deviceId&&x.deviceId!=='default')){
   const option=el('option','',d.label||'Microfone '+select.options.length);
   option.value=d.deviceId;select.append(option);
  }
  select.value=voicePrefs.inputDevice||'';
 }).catch(()=>{});
 const row=el('label','check-label'),noise=el('input');
 noise.type='checkbox';noise.checked=voicePrefs.noiseSuppression!==false;
 row.append(noise,document.createTextNode('Redução de ruído'));parent.append(row);
 const changed=()=>{
  saveVoicePrefs();
  if(mic)toast('As alterações serão usadas na próxima ativação do microfone.');
 };
 select.onchange=()=>{voicePrefs.inputDevice=select.value;changed();};
 noise.onchange=()=>{voicePrefs.noiseSuppression=noise.checked;changed();};
 if(mic)parent.append(button('secondary','Reativar com estas opções',safe(async()=>{
  if(micRecovery||!voice||reconnecting)return;
  muted=true;stopMicrophone();renderDock();status().catch(()=>{});
  await recoverListenerMic();
 })));
}
function setupMic(ctx){
 const input=mic;
 if(!ctx||!input?.getAudioTracks().some(track=>track.readyState==='live'))throw Error('Processamento de microfone indisponível.');
 for(const track of input.getAudioTracks())track.addEventListener('ended',()=>microphoneEnded(input),{once:true});
 micContext=ctx;
 const source=ctx.createMediaStreamSource(input),destination=ctx.createMediaStreamDestination();
 const analyser=micAnalyser=ctx.createAnalyser(),gain=micGain=ctx.createGain();
 micGate=ctx.createGain();
 analyser.fftSize=1024;
 source.connect(analyser);
 analyser.connect(gain);
 gain.connect(micGate);
 micGate.connect(destination);
 processedMic=destination.stream;
 lastSpeech=0;
 applyMicGate();
 ctx.audioWorklet?.addModule('/pitch-worklet.js').then(()=>{
  if(micContext!==ctx||micGain!==gain)return;
  const node=new AudioWorkletNode(ctx,'voxora-pitch',{outputChannelCount:[1]});
  node.parameters.get('semitones').value=voicePrefs.pitch||0;
  node.connect(gain);
  analyser.connect(node);
  analyser.disconnect(gain);
  pitchNode=node;
 }).catch(()=>{
  if(micContext===ctx&&voicePrefs.pitch)toast('Alteração de tonalidade indisponível neste dispositivo.',true);
 });
 const samples=new Float32Array(analyser.fftSize);
 micTimer=setInterval(()=>{
  if(micContext!==ctx)return;
  analyser.getFloatTimeDomainData(samples);
  let energy=0;
  for(const value of samples)energy+=value*value;
  const rms=Math.sqrt(energy/samples.length);
  lastLevel=Math.min(1,rms*5);
  const meter=$('mic-meter');
  if(meter)meter.value=lastLevel;
  const db=20*Math.log10(Math.max(rms,1e-8));
  if(ctx.state==='running'&&db>=-20-voicePrefs.sensitivity*.5)lastSpeech=performance.now();
  applyMicGate();
 },35);
}
function applyMicGate(){if(!micGate||!micContext)return;const active=!reconnecting&&!muted&&(voicePrefs.mode==='open'||(voicePrefs.mode==='ptt'?pttHeld:lastSpeech>0&&performance.now()-lastSpeech<250));micGain.gain.setTargetAtTime(voicePrefs.volume/100,micContext.currentTime,.015);micGate.gain.setTargetAtTime(active?1:0,micContext.currentTime,.008);processedMic?.getAudioTracks().forEach(t=>{t.enabled=!reconnecting&&!muted&&(voicePrefs.mode!=='ptt'||pttHeld);});}
function disposeMic(){pitchNode?.disconnect();pitchNode=null;clearInterval(micTimer);micTimer=null;processedMic?.getTracks().forEach(t=>t.stop());micContext?.close().catch(()=>{});processedMic=micContext=micGain=micGate=micAnalyser=null;lastSpeech=lastLevel=0;pttHeld=false;const meter=$('mic-meter');if(meter)meter.value=0;}
window.addEventListener('keydown',e=>{if(!voice||voicePrefs.mode!=='ptt'||e.code!==voicePrefs.key||e.ctrlKey||e.altKey||e.metaKey||e.target.closest?.('input,textarea,select,[contenteditable=true]')||$('modal').open)return;e.preventDefault();pttHeld=true;applyMicGate();});window.addEventListener('keyup',e=>{if(e.code===voicePrefs.key){pttHeld=false;applyMicGate();}});function releasePTT(){pttHeld=false;applyMicGate();}window.addEventListener('blur',releasePTT);document.addEventListener('visibilitychange',()=>{if(document.hidden)releasePTT();});
document.documentElement.classList.toggle('reduced-motion',localStorage.getItem('voxora-reduced-motion')==='on');
$('profile-trigger').addEventListener('contextmenu',e=>{e.preventDefault();if(!state)return;$('profile-menu').open=false;const label=el('label','','Tonalidade da minha voz'),range=el('input'),out=el('output','','');range.type='range';range.min='-6';range.max='6';range.step='1';range.value=String(voicePrefs.pitch||0);const update=()=>{const v=Number(range.value);out.textContent=v===0?'Natural':(v>0?'+':'')+v+' semitons';};update();range.oninput=()=>{update();if(pitchNode)pitchNode.parameters.get('semitones').value=Number(range.value);};label.append(range,out);modal('Alterar voz','Ajuste experimental de tonalidade do seu microfone. Confirme para salvar.',[label],'Salvar',async()=>{voicePrefs.pitch=Number(range.value);saveVoicePrefs();});const dialog=$('modal');const reset=()=>{if(pitchNode)pitchNode.parameters.get('semitones').value=voicePrefs.pitch||0;};dialog.addEventListener('close',reset,{once:true});});
api('state').then(start).catch(err=>{if(err.message!=='Faça login para continuar.')$('auth-error').textContent=err.message;});

// Mobile installation: use the platform's real PWA installation flow.
let installPrompt=null;
window.addEventListener('beforeinstallprompt',e=>{e.preventDefault();installPrompt=e;});
window.addEventListener('appinstalled',()=>{installPrompt=null;document.querySelectorAll('[data-install]').forEach(e=>e.hidden=true);});
async function installVoxora(){
 if(document.documentElement.classList.contains('tv-mode')){
  modal('Voxora na TV','No Edge do Xbox, adicione esta página aos Favoritos para voltar pelo navegador. O Voxora ainda não está nas lojas de consoles. Chamadas e captura dependem das permissões do navegador.',[],'Entendi',async()=>{});
  return;
 }
 if(installPrompt){const prompt=installPrompt;installPrompt=null;await prompt.prompt();return;}const ios=/iPhone|iPad|iPod/.test(navigator.userAgent)||navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1;modal('Instalar Voxora',ios?'No Safari, toque em Compartilhar e em Adicionar à Tela de Início.':'No Chrome ou Edge, abra o menu e escolha Instalar aplicativo ou Adicionar à tela inicial.',[],'Entendi',async()=>{});}
$('install-voxora').onclick=safe(installVoxora);$('auth-install').onclick=safe(installVoxora);
if(/VoxoraAndroid(?:Preview)?\//.test(navigator.userAgent)||matchMedia('(display-mode: standalone)').matches||navigator.standalone||window.voxoraFullscreen)document.querySelectorAll('[data-install]').forEach(e=>e.hidden=true);
if('serviceWorker' in navigator&&!window.voxoraFullscreen&&!/VoxoraAndroid(?:Preview)?\//.test(navigator.userAgent))navigator.serviceWorker.register('/sw.js').catch(()=>{});

if(/VoxoraAndroid(?:Preview)?\//.test(navigator.userAgent))$('android-download').hidden=true;
// Horizontal paging leaves the conversation mounted (draft, scroll and media).
(()=>{
 const root=$('app'), narrow=matchMedia('(max-width:680px)');
 const opened=()=>root.classList.contains('show-sidebar');
 for(const [id,label] of [['mobile-menu','Grupos e canais'],['mobile-menu-close','Voltar ao conteúdo']]){
  const button=$(id);
  button.replaceChildren(iconSvg(id==='mobile-menu'?'menu':'x'));
  button.setAttribute('aria-label',label);button.title=label;
 }
 function joinIcon(){$('join-group-icon').replaceChildren(iconSvg(narrow.matches?'link':'enter'))}
 joinIcon();narrow.addEventListener('change',joinIcon);
 const current=$('channel-name'),context=el('small','mobile-context');
 current.before(context);
 function describePage(){
  const home=$('group-name').textContent;
  context.textContent=settingsPage?'Minha conta':gid?home:current.textContent==='Conexões'?'Início':'Conexões';
  $('mobile-menu-close').title='Voltar para '+current.textContent;
  $('mobile-menu-close').setAttribute('aria-label',$('mobile-menu-close').title);
 }
 const observer=new MutationObserver(describePage);
 for(const label of [current,$('group-name')])observer.observe(label,{childList:true,characterData:true,subtree:true});
 describePage();
 $('mobile-menu').addEventListener('click',()=>{
  root.classList.remove('show-members');syncPanelControls();
 });
 let start=null;
 function resetSlide(){
  start=null;root.classList.remove('sliding');root.style.removeProperty('--slide');
 }
 narrow.addEventListener('change',resetSlide);
 root.addEventListener('touchstart',event=>{
  resetSlide();
  if(!narrow.matches||event.touches.length!==1||root.inert||root.classList.contains('show-members')||
     document.fullscreenElement||document.querySelector('dialog[open],#profile-menu[open]')||
     event.target.closest('input,textarea,select,video,audio,[contenteditable],#call-dock,.profile,.stream-fullscreen'))return;
  for(let n=event.target;n&&n!==root;n=n.parentElement){
   if(n.scrollWidth>n.clientWidth+2&&/auto|scroll/.test(getComputedStyle(n).overflowX))return;
  }
  const {clientX:x,clientY:y}=event.touches[0];
  start={x,y,open:opened(),distance:0};
 },{passive:true});
 root.addEventListener('touchmove',event=>{
  if(!start)return;
  if(!event.cancelable||event.touches.length!==1||opened()!==start.open)return resetSlide();
  const t=event.touches[0],dx=(t.clientX-start.x)*(start.open?-1:1),dy=Math.abs(t.clientY-start.y);
  if(!root.classList.contains('sliding')){
   if(Math.max(Math.abs(dx),dy)<10)return;
   if(dx<dy*1.4)return resetSlide();
   root.classList.add('sliding');
  }
  event.preventDefault();
  start.distance=Math.max(0,Math.min(innerWidth,dx));
  root.style.setProperty('--slide',(start.open?innerWidth-start.distance:start.distance)+'px');
 },{passive:false});
 root.addEventListener('touchcancel',resetSlide,{passive:true});
 root.addEventListener('touchend',()=>{
  const change=start&&opened()===start.open&&start.distance>=Math.min(130,innerWidth*.30);
  resetSlide();
  if(change)$(opened()?'mobile-menu-close':'mobile-menu').click();
 },{passive:true});
})();

// TV browser mode. Keep normal pointer/keyboard operation when the console
// handles the controller itself or the browser does not expose Gamepad API.
(()=>{
 const flag=new URLSearchParams(location.search).get('tv');
 if(flag!=='1'&&(flag==='0'||!/Xbox/i.test(navigator.userAgent)))return;
 document.documentElement.classList.add('tv-mode');
 const hint=el('div','tv-hint');
 hint.append(el('b','','A'),' Escolher',el('b','','B'),' Voltar');
 $('auth-install').after(hint);
 for(const button of document.querySelectorAll('[data-install]')){
  button.textContent='Como usar no Xbox';
  button.onclick=()=>modal('Voxora no Xbox','Salve esta página nos Favoritos do Edge. Use o cursor do navegador ou o direcional, se o controle estiver disponível. A confirma e B fecha esta janela. O microfone depende do navegador. Para jogar e conversar ao mesmo tempo, use o celular para a chamada.',[],'Entendi',async()=>{});
 }
 if(!navigator.mediaDevices?.getDisplayMedia){
  $('share').onclick=()=>toast('Este navegador não permite transmitir a tela do console. Use uma fonte de captura no computador.');
 }
 const controls='button,a[href],input,textarea,select,summary,[tabindex="0"]';
 const scope=()=>document.querySelector('dialog[open]')||document;
 const usable=n=>n?.matches(controls)&&!n.matches(':disabled')&&!n.closest('[hidden],[inert],[aria-hidden="true"]')&&n.getClientRects().length&&getComputedStyle(n).visibility==='visible';
 function focus(n){
  if(!n)return;
  n.focus({preventScroll:true});
  n.scrollIntoView({block:'nearest',inline:'nearest'});
 }
 function move(dx,dy){
  const items=[...scope().querySelectorAll(controls)].filter(usable);
  const from=document.activeElement;
  if(!items.includes(from))return focus(items[0]);
  const a=from.getBoundingClientRect();
  let best=Infinity,next;
  for(const n of items){
   const b=n.getBoundingClientRect(),x=b.left+b.width/2-a.left-a.width/2,y=b.top+b.height/2-a.top-a.height/2;
   const forward=x*dx+y*dy;
   if(forward<3)continue;
   const side=dx?Math.max(0,b.top-a.bottom,a.top-b.bottom):Math.max(0,b.left-a.right,a.left-b.right);
   const cost=forward+side*4+Math.abs(x*dy-y*dx)*.35;
   if(cost<best){best=cost;next=n}
  }
  focus(next);
 }
 function back(){
  if($('modal').open)return $('modal-close').click();
  if($('profile-menu').open){$('profile-menu').open=false;return focus($('profile-trigger'))}
  document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
 }
 const dirs=[[0,-1],[0,1],[-1,0],[1,0]];
 let nativeUntil=0;
 document.addEventListener('keydown',e=>{
  if(!e.isTrusted||e.altKey||e.ctrlKey||e.metaKey)return;
  const d=dirs[['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].indexOf(e.key)];
  if(d||e.key==='Enter'||e.key==='Escape')nativeUntil=performance.now()+180;
  if(!d||e.defaultPrevented||e.target.closest('textarea,select,[contenteditable],video,input[type=range]'))return;
  if(e.target.matches('input')&&d[0])return;
  e.preventDefault();move(...d);
 });
 let frame=0,last='',repeat=0;
 function poll(now){
  frame=0;
  if(document.hidden)return;
  let pad;
  try{pad=Array.from(navigator.getGamepads()).find(p=>p?.mapping==='standard')}catch{return}
  if(!pad){last='';return}
  const key=[12,13,14,15,0,1].find(i=>pad.buttons[i]?.pressed);
  // Require a neutral controller after opening or switching back to the tab.
  if(key===undefined)last=null;
  else if(!document.hasFocus()||now<nativeUntil)last='';
  else if(last===null||(last!==''&&key>=12&&(key!==last||now>=repeat))){
   repeat=now+(key===last?170:400);
   last=key;
   if(key>=12)move(...dirs[key-12]);
   else if(key===1)back();
   else{
    const n=document.activeElement;
    if(usable(n)&&scope().contains(n))n.click();
    else move(0,1);
   }
  }
  frame=requestAnimationFrame(poll);
 }
 function resume(){if(!frame&&!document.hidden){last='';frame=requestAnimationFrame(poll)}}
 window.addEventListener('gamepadconnected',resume);
 document.addEventListener('visibilitychange',resume);
 resume();
})();
