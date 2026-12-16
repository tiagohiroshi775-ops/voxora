'use strict';
// Run the production encoder adjustment against actual local WebRTC transports.
// No mocked sender, decoder, frame counts or getStats. 4K and high FPS are tested
// separately to avoid conflating encoder capacity with the correctness of controls.
module.exports=async function verifyQualityMedia(){
 const pause=ms=>new Promise(r=>setTimeout(r,ms));
 const assert=(ok,msg)=>{if(!ok)throw Error(msg);};
 const wait=async(fn,label,timeout=50000)=>{const end=performance.now()+timeout;while(performance.now()<end){const value=await fn();if(value)return value;await pause(250);}throw Error('Media timeout: '+label);};
 const active=[];
 async function source(width,height,rate,useGenerator=false){
  const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;
  const ctx=canvas.getContext('2d',{alpha:false});ctx.fillStyle='#102030';ctx.fillRect(0,0,width,height);
  let track,writer,frames=0,pending=false,ended=false;
  if(useGenerator&&typeof MediaStreamTrackGenerator==='function'&&typeof VideoFrame==='function'){
   track=new MediaStreamTrackGenerator({kind:'video'});writer=track.writable.getWriter();
  }else track=canvas.captureStream(rate).getVideoTracks()[0];
  track.contentHint='motion';
  const tick=async()=>{if(ended||pending)return;pending=true;try{
   ctx.fillStyle=frames%2?'#ffffff':'#184060';ctx.fillRect(0,0,Math.min(width,160),Math.min(height,90));
   ctx.fillStyle='#09c';ctx.fillRect((frames*3)%Math.max(1,width-20),height-20,20,20);
   if(writer){const frame=new VideoFrame(canvas,{timestamp:Math.round(performance.now()*1000)});try{await writer.write(frame);}finally{frame.close();}}else track.requestFrame?.();
   frames++;
  }finally{pending=false;}};
  const timer=setInterval(()=>tick().catch(()=>{}),Math.max(4,Math.floor(1000/rate)));
  active.push(()=>{ended=true;clearInterval(timer);track.stop();writer?.abort().catch(()=>{});});
  await wait(()=>track.getSettings().width===width&&track.getSettings().height===height,'source '+width+'x'+height,10000);
  return {track,count:()=>frames};
 }
 async function gather(pc){await wait(()=>pc.iceGatheringState==='complete','ICE gathering',10000);}
 async function pair(track){
  const tx=new RTCPeerConnection({iceServers:[]}),rx=new RTCPeerConnection({iceServers:[]});
  const video=document.createElement('video');video.muted=true;video.autoplay=true;video.playsInline=true;
  active.push(()=>{tx.close();rx.close();video.srcObject=null;});
  rx.ontrack=e=>{if(e.track.kind==='video'){video.srcObject=new MediaStream([e.track]);video.play().catch(()=>{});}};
  tx.addTransceiver('audio',{direction:'inactive'});
  tx.addTransceiver(track,{direction:'sendonly',sendEncodings:[{scaleResolutionDownBy:Math.max(1,track.getSettings().height/720),maxFramerate:30,maxBitrate:2500000}]});
  await tx.setLocalDescription(await tx.createOffer());await gather(tx);await rx.setRemoteDescription(tx.localDescription);
  await rx.setLocalDescription(await rx.createAnswer());await gather(rx);await tx.setRemoteDescription(rx.localDescription);
  await wait(()=>tx.connectionState==='connected'&&rx.connectionState==='connected','peer connection',20000);
  const p={pc:tx,videoQuality:'auto',videoFps:'auto'};
  const set=async(q,f,expectedScale)=>{p.videoQuality=q;p.videoFps=f;assert(await applyVideoQuality(p),'setParameters failed '+q+'/'+f);
   const enc=tx.getTransceivers()[1].sender.getParameters().encodings[0];
   assert(Math.abs(enc.scaleResolutionDownBy-expectedScale)<.01,'wrong resolution scale '+JSON.stringify(enc));assert(enc.maxFramerate===Number(f),'wrong FPS ceiling '+JSON.stringify(enc));
   assert(enc.maxBitrate>0,'missing bitrate ceiling');return enc;};
  const stats=async()=>[...(await rx.getStats()).values()].find(x=>x.type==='inbound-rtp'&&(x.kind||x.mediaType)==='video'&&x.framesDecoded>0);
  const dimensions=async(w,h)=>await wait(async()=>{const s=await stats();return s&&Math.abs(s.frameWidth-w)<=2&&s.frameHeight===h&&Math.abs(video.videoWidth-w)<=2&&video.videoHeight===h?s:null;},'decoded '+w+'x'+h);
  let sample;const measure=async(ms=3500)=>{const a=await wait(stats,'decoded frames');await pause(ms);const b=await stats();assert(b&&b.timestamp>a.timestamp&&b.framesDecoded>=a.framesDecoded,'invalid decoded counters');const reports=await rx.getStats();
   const pair=[...reports.values()].find(r=>r.type==='candidate-pair'&&r.nominated);
   sample={kbps:8*(b.bytesReceived-a.bytesReceived)/(b.timestamp-a.timestamp),dropped:b.framesDropped-a.framesDropped,freezes:b.freezeCount-a.freezeCount,rttMs:pair?.currentRoundTripTime*1000,decodeMs:1000*(b.totalDecodeTime-a.totalDecodeTime)/(b.framesDecoded-a.framesDecoded)};
   return (b.framesDecoded-a.framesDecoded)*1000/(b.timestamp-a.timestamp);};
  return {sample:()=>sample,set,dimensions,measure,stats,close:()=>{tx.close();rx.close();video.srcObject=null;}};
 }
 try{
  const uhd=await source(3840,2160,15);
  const main=await pair(uhd.track),other=await pair(uhd.track);
  await main.set('720','30',3);await other.set('480','30',4.5);
  await main.dimensions(1280,720);await other.dimensions(854,480);
  const full=await main.set('2160','30',1);const got4k=await main.dimensions(3840,2160);
  const independent=await other.stats();assert(independent&&independent.frameHeight===480,'other viewer quality was changed');
  await main.set('720','30',3);await main.dimensions(1280,720);
  main.close();other.close();uhd.track.stop();
  const fast=await source(320,180,144,true),fps=await pair(fast.track);
  await fps.set('2160','30',1);await fps.dimensions(320,180);await pause(1500);const low=await fps.measure();
  const started=performance.now(),before=fast.count();await fps.set('2160','144',1);await pause(2500);const high=await fps.measure(4500),highSample=fps.sample(),sourceRate=(fast.count()-before)*1000/(performance.now()-started);
  assert(low>=10&&low<=36,'30 FPS did not constrain decoded frame rate: '+low);
  assert(high>low+8&&high>=40,'144 FPS setting did not increase decoded frame rate: '+JSON.stringify({low,high,sourceRate}));
  await fps.set('2160','30',1);await pause(1500);const restored=await fps.measure();assert(restored<=36&&restored<high-8,'FPS did not decrease again');
  return {highSample,decoded4k:[got4k.frameWidth,got4k.frameHeight],independentViewer:[independent.frameWidth,independent.frameHeight],bitrate4k:full.maxBitrate,sourceFps:sourceRate,decoded30:low,decoded144:high,decoded30Restored:restored,actual144Observed:high>=130};
 }finally{for(const stop of active.reverse())try{stop();}catch{}}
};
