'use strict';
// Android supplies a private port only to the top-level HTTPS document.
window.voxoraShare = (() => {
 let port, active;
 function stop() {
  const s=active;
  if(!s)return;
  active=null;
  clearTimeout(s.timer);
  s.pc.close();
  port.postMessage(JSON.stringify({type:'stop',id:s.id}));
  if(s.track) s.ended();
  else s.reject(new DOMException('Transmissão encerrada.','AbortError'));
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
   if(active===s)port.postMessage(JSON.stringify({type:'answer',sdp:s.pc.localDescription.sdp,id:s.id}));
  } catch { if(active===s)stop(); }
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
   s.timer=setTimeout(()=>{if(active===s)stop();},60000);
   pc.onconnectionstatechange=()=>{
    if(active===s&&['failed','closed'].includes(pc.connectionState))stop();
   };
   pc.ontrack=({track})=>{
    if(track.kind!=='video'||active!==s)return;
    const ready=()=>{
     if(active!==s||s.track)return;
     clearTimeout(s.timer);
     s.track=track;
     resolve(new MediaStream([track]));
    };
    track.onunmute=ready;
    if(!track.muted)ready();
   };
   port.postMessage(JSON.stringify({type:'request',id:s.id}));
  });
 }
 return {stop,mobile,native:()=>!!port};
})();
