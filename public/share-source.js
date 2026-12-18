'use strict';
// Android supplies a private port only to the top-level HTTPS document.
window.voxoraShare = (() => {
 let port, active;
 function stop(reason) {
  const s=active;
  if(!s)return;
  active=null;
  clearTimeout(s.timer);
  if(s.probe)s.probe.srcObject=null;
  s.pc.close();
  port.postMessage(JSON.stringify({type:'stop',id:s.id}));
  if(s.track) s.ended();
  else s.reject(reason||new DOMException('Transmissão encerrada.','AbortError'));
 }
 async function receive(event) {
  const s=active;
  if(!s)return;
  try {
   const msg=JSON.parse(event.data);
   if(msg.id!==s.id)return;
   if(msg.type==='stop')return stop();
   if(msg.type!=='offer'||s.pc.remoteDescription)return;
   await s.pc.setRemoteDescription({type:'offer',sdp:msg.sdp});
   await s.pc.setLocalDescription(await s.pc.createAnswer());
   if(s.pc.iceGatheringState!=='complete')await new Promise(resolve=>{
    const done=()=>{clearTimeout(timer);s.pc.removeEventListener('icegatheringstatechange',check);resolve()};
    const check=()=>{if(s.pc.iceGatheringState==='complete')done()};
    const timer=setTimeout(done,3000);
    s.pc.addEventListener('icegatheringstatechange',check);check();
   });
   if(active===s)port.postMessage(JSON.stringify({type:'answer',sdp:s.pc.localDescription.sdp,id:s.id}));
  } catch { if(active===s)stop(Error('Falha ao negociar a captura do Android.')); }
 }
 window.addEventListener('message',e=>{
  if(port||e.data!=='voxora.android.capture.v1'||e.ports.length!==1||window!==top||!isSecureContext)return;
  if(e.origin && e.origin!=='null' && e.origin!==location.origin)return;
  port=e.ports[0];
  port.onmessage=receive;
 });
 function mobile(ended) {
  if(!port||active)throw Error('Captura Android indisponível.');
  return new Promise((resolve,reject)=>{
   const pc=new RTCPeerConnection({iceServers:[]});
   const s=active={pc,ended,reject,id:crypto.randomUUID()};
   s.timer=setTimeout(()=>{if(active===s)stop(Error('A captura expirou. Autorize o compartilhamento no Android.'));},60000);
   pc.onconnectionstatechange=()=>{
    if(active===s&&['failed','closed'].includes(pc.connectionState))stop();
   };
   pc.ontrack=({track})=>{
    if(track.kind!=='video'||active!==s)return;
    const probe=s.probe=document.createElement('video');
    probe.muted=true;probe.playsInline=true;
    const stream=new MediaStream([track]);
    probe.srcObject=stream;
    clearTimeout(s.timer);
    s.timer=setTimeout(()=>{
     if(active===s)stop(Error('Nenhuma imagem recebida. Tente compartilhar a tela inteira e abra um app sem proteção de vídeo.'));
    },15000);
    const ready=()=>{
     if(active!==s||s.track||!probe.videoWidth||!probe.videoHeight||probe.readyState<2)return;
     clearTimeout(s.timer);
     s.track=track;
     probe.srcObject=null;s.probe=null;
     resolve(stream);
    };
    probe.onplaying=ready;
    track.onended=()=>{if(active===s)stop()};
    probe.play().then(ready).catch(()=>{if(active===s&&!s.track)stop(Error('Não foi possível exibir a captura no Android.'))});
   };
   port.postMessage(JSON.stringify({type:'request',id:s.id}));
  });
 }
 return {stop,mobile,native:()=>!!port};
})();
