'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {nextAdaptation,sampleInbound}=require('../public/stream-performance.js');
const steps=(state,reason,count)=>{for(let i=0;i<count;i++)state=nextAdaptation(state,reason);return state;};
test('CPU and network pressure reduce automatic quality gradually; manual controls stay outside the helper',()=>{
 let state=steps(null,'cpu',1);assert.equal(state.quality,'auto');
 state=steps(state,'cpu',1);assert.equal(state.quality,'720');
 state=steps(state,'bandwidth',2);assert.equal(state.quality,'480');
 state=steps(state,'cpu',8);assert.equal(state.quality,'360');
});
test('recovery is slower than degradation and does not oscillate on isolated samples',()=>{
 let state=steps(null,'bandwidth',2);state=steps(state,'none',4);assert.equal(state.quality,'720');
 state=steps(state,'other',1);state=steps(state,'none',4);assert.equal(state.quality,'720');
 state=steps(state,'none',1);assert.equal(state.quality,'auto');
 state=steps(state,'cpu',1);state=steps(state,'none',1);state=steps(state,'cpu',1);assert.equal(state.quality,'auto');
});
test('unavailable stats do not treat uncertainty as spare capacity',()=>{
 const state=steps(steps(null,'cpu',2),undefined,30);assert.equal(state.quality,'720');
});
test('inbound metrics use deltas, including zero FPS and optional counters',()=>{
 const previous={id:'a',timestamp:1000,framesDecoded:40,bytesReceived:1000,framesDropped:3,freezeCount:1};
 const current={id:'a',timestamp:3000,framesDecoded:160,bytesReceived:501000,framesDropped:7,freezeCount:2};
 assert.deepEqual(sampleInbound(current,previous),{fps:60,kbps:2000,dropped:4,freezes:1});
 assert.equal(sampleInbound({...current,framesDecoded:40},previous).fps,0);
 assert.deepEqual(sampleInbound({...current,id:'b',framesPerSecond:30},previous),{fps:30,kbps:null,dropped:null,freezes:null});
 assert.deepEqual(sampleInbound({...current,timestamp:1000},previous),{fps:null,kbps:null,dropped:null,freezes:null});
 assert.equal(sampleInbound({...current,framesDropped:1},previous).dropped,null);
});
