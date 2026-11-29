'use strict';
const assert=require('node:assert/strict');
const {app}=require('electron');
const {startDesktop}=require('../desktop/runtime.cjs');
const origin='http://127.0.0.1:3000';
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function waitFor(fn,timeout=12000){const end=Date.now()+timeout;while(Date.now()<end){if(await fn())return;await delay(100);}throw Error('Desktop parity condition timed out');}
(async()=>{
 const win=await startDesktop(origin);
 assert.ok(win&&!win.isDestroyed());
 const wc=win.webContents;
 assert.equal(wc.getURL(),origin+'/');
 const page=await wc.executeJavaScript(`({title:document.title,script:document.querySelector('script[src*="app.js"]')?.getAttribute('src'),style:document.querySelector('link[href*="style.css"]')?.getAttribute('href'),bridge:typeof window.voxoraFullscreen?.set,app:!!document.getElementById('app')})`);
 assert.equal(page.script,'/app.js?v=1.5.8');assert.equal(page.style,'/style.css?v=1.5.8');assert.equal(page.bridge,'function');assert.ok(page.app);
 win.focus();
 // The same deployed JS is exercised in the real Electron renderer, with synthetic video instead of capturing a private desktop.
 await wc.executeJavaScript(`(()=>{const canvas=document.createElement('canvas');canvas.width=640;canvas.height=360;const ctx=canvas.getContext('2d');ctx.fillRect(0,0,640,360);const card=document.createElement('div');card.className='stream-card';const video=document.createElement('video');video.muted=true;video.srcObject=canvas.captureStream(20);const button=document.createElement('button');button.className='stream-fullscreen';card.append(video,button);document.body.append(card);window.__testCard=card;toggleStreamFullscreen(card);})()`,true);
 await waitFor(async()=>wc.executeJavaScript(`(()=>{const v=document.querySelector('.stream-viewer video');if(!v)return false;const r=v.getBoundingClientRect();return r.x===0&&r.y===0&&r.width>=innerWidth-2&&r.height>=innerHeight-2;})()`));
 await waitFor(()=>win.isFullScreen(),20000);
 await wc.executeJavaScript('closeStreamViewer()',true);
 await waitFor(async()=>!win.isFullScreen()&&await wc.executeJavaScript('!document.querySelector(".stream-viewer")'));
 console.log('Real Electron loaded the same web assets and entered/exited native fullscreen.');
 app.exit(0);
})().catch(e=>{console.error(e);app.exit(1);});
setTimeout(()=>app.exit(1),45000).unref();
