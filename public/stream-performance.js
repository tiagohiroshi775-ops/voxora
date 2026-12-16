'use strict';
// Pure WebRTC helpers; usable by the browser and Node's test runner.
(function(){
 const levels=['auto','720','480','360'];
 function nextAdaptation(previous,reason){
  const level=Math.max(0,levels.indexOf(previous?.quality));
  let bad=previous?.bad||0,good=previous?.good||0,index=level;
  if(reason==='cpu'||reason==='bandwidth'){
   bad++;good=0;
   if(bad>=2){index=Math.min(levels.length-1,index+1);bad=0;}
  }else if(reason==='none'){
   good++;bad=0;
   if(good>=5){index=Math.max(0,index-1);good=0;}
  }else{bad=0;good=0;} // Missing or unknown stats are not evidence of spare capacity.
  return {quality:levels[index],bad,good};
 }
 function counterDelta(current,previous,key){
  if(!current||!previous||current.id!==previous.id||!Number.isFinite(current.timestamp)||!Number.isFinite(previous.timestamp)||current.timestamp<=previous.timestamp)return null;
  const a=current[key],b=previous[key];
  return Number.isFinite(a)&&Number.isFinite(b)&&a>=b?a-b:null;
 }
 function sampleInbound(current,previous){
  const seconds=(current?.timestamp-previous?.timestamp)/1000;
  const frames=counterDelta(current,previous,'framesDecoded'),bytes=counterDelta(current,previous,'bytesReceived');
  return {
   fps:frames!==null?frames/seconds:Number.isFinite(current?.framesPerSecond)&&current.framesPerSecond>=0?current.framesPerSecond:null,
   kbps:bytes!==null?bytes*8/seconds/1000:null,
   dropped:counterDelta(current,previous,'framesDropped'),
   freezes:counterDelta(current,previous,'freezeCount')
  };
 }
 function captureConstraints(mode,fps=60){
  const gamer=mode==='gamer',rate=gamer?60:mode==='quality'?144:fps;
  return {width:gamer?{ideal:1280,max:1280}:{ideal:3840},
   height:gamer?{ideal:720,max:720}:{ideal:2160},frameRate:{ideal:rate,max:rate}};
 }
 function audienceRate(peers,profiles){
  let rate=0;
  for(const p of peers){
   if(!p.wantScreen)continue;
   const key=p.videoQuality==='auto'?p.adaptiveQuality||'auto':p.videoQuality;
   rate=Math.max(rate,Number(p.videoFps)||profiles[key][1]);
  }
  return rate||30;
 }
 function sampleOutbound(row,prev){
  const frames=counterDelta(row,prev,'framesEncoded'),time=counterDelta(row,prev,'totalEncodeTime');
  const seconds=(row.timestamp-prev?.timestamp)/1000;
  return {fps:frames===null?null:frames/seconds,encodeMs:frames&&time!==null?1000*time/frames:null};
 }
 const helpers=Object.freeze({captureConstraints,audienceRate,sampleOutbound,nextAdaptation,sampleInbound});
 if(typeof module==='object'&&module.exports)module.exports=helpers;
 else window.voxoraStreamPerformance=helpers;
})();
