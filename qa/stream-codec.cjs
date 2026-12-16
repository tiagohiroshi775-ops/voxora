'use strict';
// Synthetic VP8 comparison only. No desktop access, signaling or external network.
const {chromium}=require('playwright');
const {launchOptions}=require('./browser-runtime.cjs');
(async()=>{
const b=await chromium.launch(launchOptions());
try{
const page=await b.newPage({viewport:{width:1600,height:900}});
await page.route('http://localhost/',r=>r.fulfill({contentType:'text/html',body:'<title>VoxoraBench</title><body style="margin:0"><canvas width="1600" height="900"></canvas>'}));
await page.goto('http://localhost/');
await page.addScriptTag({path:'public/stream-performance.js'});
await page.evaluate(()=>{let n=0;const c=document.querySelector('canvas').getContext('2d');function draw(){c.fillStyle='#135';c.fillRect(0,0,1600,900);c.fillStyle='orange';c.fillRect((n++*12)%1600,10,200,860);requestAnimationFrame(draw)}draw()});
for(const mode of process.argv.length>2?process.argv.slice(2):['base','auto','gamer']){
console.log(mode,await page.evaluate(async mode=>{
// v1.6.1 (e4d126c) requested up to 144 FPS without a maximum width or height.
const video=mode==='base'?{width:{},height:{},frameRate:{max:144}}:voxoraStreamPerformance.captureConstraints(mode);
const canvas=document.querySelector('canvas');
canvas.width=video.width.max||1600;canvas.height=video.height.max||900;
const s=canvas.captureStream(video.frameRate.max),track=s.getVideoTracks()[0];
track.contentHint='motion';
const reader=new MediaStreamTrackProcessor({track}).readable.getReader();
const {width,height}=track.getSettings();
let count=0,bytes=0,decoded=0,skip=0,lat=0;
const decoder=new VideoDecoder({output:f=>{decoded++;lat+=performance.now()-f.timestamp/1000;f.close()},error:console.error});
decoder.configure({codec:'vp8',optimizeForLatency:true});
const encoder=new VideoEncoder({output:c=>{bytes+=c.byteLength;decoder.decode(c)},error:console.error});
encoder.configure({codec:'vp8',width,height,bitrate:mode==='gamer'?2500000:4000000,framerate:60,latencyMode:'realtime'});
const start=performance.now();
while(performance.now()-start<5000){
const {value:f}=await reader.read();count++;
if(encoder.encodeQueueSize<3){const v=new VideoFrame(f,{timestamp:Math.round(performance.now()*1000)});encoder.encode(v);v.close()}else skip++;
f.close();
}
await encoder.flush();await decoder.flush();const dt=(performance.now()-start)/1000;
track.stop();decoder.close();encoder.close();
return {width,height,capture:count/dt,decode:decoded/dt,skip,kbps:bytes*8/dt/1000,ms:lat/decoded}
},mode))}
}finally{await b.close()}
})()
