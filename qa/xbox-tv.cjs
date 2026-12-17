'use strict';
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.TV_CHROME||undefined});
 try{
  const page=await browser.newPage({viewport:{width:1280,height:720},serviceWorkers:'block'});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(3500);
  await page.route('**/*',route=>{
   const file=new URL(route.request().url()).pathname;
   if(file==='/')return route.fulfill({path:path.resolve('public/index.html')});
   if(/^\/[a-z.-]+\.(js|css|svg)$/.test(file))return route.fulfill({path:path.resolve('public'+file)});
   return route.fulfill({status:401,json:{error:'test'}});
  });
  await page.addInitScript(()=>{
   window.pad=-1;
   Object.defineProperty(navigator,'getGamepads',{value:()=>[{mapping:'standard',buttons:Array.from({length:16},(_,i)=>({pressed:i===window.pad}))}]});
  });
  await page.goto('https://localhost/');
  assert.equal(await page.locator('.tv-mode').count(),0);
  await page.goto('https://localhost/?tv=1');
  await page.waitForSelector('.tv-mode #auth-install');
  assert.equal(await page.locator('#desktop-download').isVisible(),false);
  async function press(key){
   for(const i of [key,-1])await page.evaluate(i=>new Promise(resolve=>{
    window.pad=i;requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()));
   }),i);
  }
  await press(13);
  assert.equal(await page.evaluate(()=>document.activeElement.name),'username');
  await press(13);
  assert.equal(await page.evaluate(()=>document.activeElement.name),'password');
  await page.locator('#auth-install').focus();
  await press(0);
  await page.waitForSelector('#modal[open]');
  await press(1);
  assert.equal(await page.locator('#modal').isVisible(),false);
  await page.evaluate(()=>{
   $('auth').hidden=true;$('app').hidden=false;
   state={me:{id:'me',name:'Teste'},groups:[{id:'g',name:'Clube',members:[],channels:['geral','jogos'].map(name=>({id:name,name,type:'text',participants:[],messages:[]}))}]};
   selectGroup('g');
  });
  await page.locator('.channel.active').focus();
  await press(13);await press(0);
  assert.equal(await page.locator('#channel-name').innerText(),'jogos');
  for(const [width,height] of [[1280,720],[1920,1080]]){
   await page.setViewportSize({width,height});
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth&&$('content').clientWidth>300));
  }
  assert.deepEqual(errors,[]);
  console.log('TV navigation passed');
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
