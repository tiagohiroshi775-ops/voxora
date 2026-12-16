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
 const helpers=Object.freeze({nextAdaptation,sampleInbound});
 if(typeof module==='object'&&module.exports)module.exports=helpers;
 else window.voxoraStreamPerformance=helpers;
})();
