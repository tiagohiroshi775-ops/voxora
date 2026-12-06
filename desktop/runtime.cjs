const {app,BrowserWindow,session,shell,dialog,desktopCapturer,ipcMain}=require('electron');
const path=require('node:path');
const {initUpdates}=require('./updater.cjs');

function chooseCaptureSource(parent,sources,allowAudio){
 return new Promise(resolve=>{
  const picker=new BrowserWindow({parent,modal:true,show:false,width:860,height:620,minWidth:660,minHeight:480,backgroundColor:'#151821',title:'Voxora — Compartilhar tela',autoHideMenuBar:true,webPreferences:{preload:path.join(__dirname,'capture-preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true}});
  const wc=picker.webContents;let settled=false;
  const finish=value=>{if(settled)return;settled=true;ipcMain.removeListener('voxora:capture-choice',onChoice);resolve(value);if(!picker.isDestroyed())picker.destroy();};
  const onChoice=(event,value)=>{if(event.sender!==wc||event.senderFrame!==wc.mainFrame)return;if(value===null)return finish(null);if(value&&typeof value.id==='string'&&sources.some(s=>s.id===value.id))finish({id:value.id,audio:allowAudio&&value.audio===true});};
  ipcMain.on('voxora:capture-choice',onChoice);
  picker.on('closed',()=>finish(null));
  wc.on('will-navigate',e=>e.preventDefault());wc.setWindowOpenHandler(()=>({action:'deny'}));
  wc.on('render-process-gone',()=>finish(null));
  picker.once('ready-to-show',()=>{if(!picker.isDestroyed())picker.show();});
  picker.loadFile(path.join(__dirname,'capture-picker.html')).then(()=>{if(!picker.isDestroyed())wc.send('voxora:capture-sources',{allowAudio,sources:sources.map(s=>({id:s.id,name:s.name,type:s.id.startsWith('screen:')?'screen':'window',thumbnail:s.thumbnail.isEmpty()?'':s.thumbnail.toDataURL()}))});}).catch(()=>finish(null));
 });
}
function startDesktop(origin){
 const trusted=url=>{try{return new URL(url).origin===origin}catch{return false}};
 return app.whenReady().then(()=>{
const ses=session.defaultSession;
ses.setPermissionRequestHandler((wc,p,cb,d)=>cb(trusted(d.requestingUrl||wc.getURL())&&['media','display-capture'].includes(p)));
ses.setPermissionCheckHandler((wc,p,o)=>trusted(o)&&['media','display-capture'].includes(p));
const splash=new BrowserWindow({width:640,height:460,frame:false,resizable:false,center:true,show:false,backgroundColor:'#11131b',webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true}});
let splashShownAt=0;
splash.removeMenu();splash.webContents.on('will-navigate',e=>e.preventDefault());splash.webContents.setWindowOpenHandler(()=>({action:'deny'}));splash.once('ready-to-show',()=>{if(!splash.isDestroyed()){splashShownAt=Date.now();splash.show();}});splash.loadFile(path.join(__dirname,'splash.html')).catch(()=>{if(!splash.isDestroyed())splash.destroy();});
const win=new BrowserWindow({show:false,width:1280,height:800,minWidth:720,minHeight:500,backgroundColor:'#11131b',title:'Voxora',webPreferences:{preload:path.join(__dirname,'fullscreen-preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true,disableHtmlFullscreenWindowResize:true,autoplayPolicy:'no-user-gesture-required'}});
win.removeMenu();
let capturePending=false;
ses.setDisplayMediaRequestHandler(async(request,callback)=>{
 let granted=null;
 if(capturePending||win.isDestroyed()||!request.userGesture||!request.videoRequested||!trusted(request.securityOrigin)||!request.frame||request.frame!==win.webContents.mainFrame){callback({});return;}
 capturePending=true;
 try{
  const sources=await desktopCapturer.getSources({types:['screen','window'],thumbnailSize:{width:480,height:270}});
  if(!sources.length||win.isDestroyed())return;
  const choice=await chooseCaptureSource(win,sources,process.platform==='win32'&&request.audioRequested);
  const source=choice&&sources.find(s=>s.id===choice.id);
  if(source&&!win.isDestroyed()&&request.frame===win.webContents.mainFrame&&trusted(win.webContents.getURL()))granted={video:source,...(process.platform==='win32'&&request.audioRequested&&choice.audio===true?{audio:'loopback'}:{})};
 }catch(error){console.error('Display capture selection failed:',error.message);}
 finally{capturePending=false;try{callback(granted||{});}catch(error){console.error('Display capture request ended:',error.message);}}
});
// One native owner for the shared viewer. DOM fullscreen is only used by the browser's own video controls.
let viewerActive=false,htmlActive=false,owned=false,restorePending=false;
function authorized(event,enabled){
 const frame=event.senderFrame;
 return !win.isDestroyed()&&event.sender===win.webContents&&frame&&frame.parent===null&&trusted(frame.url)&&trusted(win.webContents.getURL())&&typeof enabled==='boolean';
}
function syncNative(){
 if(win.isDestroyed())return;
 if(viewerActive||htmlActive){
  if(!win.isFullScreen()){owned=true;win.setFullScreen(true);}
 }else if(owned){
  owned=false;
  if(win.isFullScreen()){restorePending=true;win.setFullScreen(false);}
 }
}
function setViewer(event,enabled){
 if(!authorized(event,enabled)){console.warn('Voxora fullscreen IPC rejected');return false;}
 viewerActive=enabled;syncNative();
 return true;
}
ipcMain.on('voxora:viewer-fullscreen',setViewer);
ipcMain.handle('voxora:viewer-native',async(event,enabled)=>{
 if(!setViewer(event,enabled))return false;
 // Fullscreen transitions may be asynchronous; confirm the result, not just receipt.
 for(let i=0;i<40&&!win.isDestroyed();i++){
  if(win.isFullScreen()===(viewerActive||htmlActive))return true;
  await new Promise(resolve=>setTimeout(resolve,50));
 }
 console.warn('Voxora fullscreen transition not confirmed',win.isDestroyed()?'closed':JSON.stringify({enabled,bounds:win.getBounds(),fullscreen:win.isFullScreen()}));
 return false;
});
win.on('enter-html-full-screen',()=>{htmlActive=true;setImmediate(syncNative);});
win.on('leave-html-full-screen',()=>{htmlActive=false;setImmediate(syncNative);});
win.on('leave-full-screen',()=>{if(restorePending){restorePending=false;return;}if(viewerActive||htmlActive){viewerActive=htmlActive=owned=false;win.webContents.send('voxora:viewer-exit');}});
win.webContents.on('did-start-navigation',(_e,_url,isInPlace,isMainFrame)=>{if(isMainFrame&&!isInPlace){viewerActive=htmlActive=false;syncNative();}});
win.on('closed',()=>{ipcMain.removeListener('voxora:viewer-fullscreen',setViewer);ipcMain.removeHandler('voxora:viewer-native');});
win.webContents.on('will-navigate',(e,url)=>{if(!trusted(url))e.preventDefault()});
win.webContents.setWindowOpenHandler(({url})=>{if(/^https:\/\//i.test(url))shell.openExternal(url).catch(()=>{});return {action:'deny'}});
let loaded=false;
const closeSplash=()=>{if(!splash.isDestroyed())splash.destroy();};
const timeout=setTimeout(()=>{if(!loaded&&!win.isDestroyed()){closeSplash();dialog.showErrorBox('Voxora','Não foi possível conectar ao servidor. Verifique sua internet e abra o aplicativo novamente.');win.destroy();}},30000);
win.once('closed',()=>{clearTimeout(timeout);closeSplash();});
return win.loadURL(origin).then(async()=>{if(win.isDestroyed())return;loaded=true;clearTimeout(timeout);if(!splash.isDestroyed()&&!splashShownAt)await new Promise(resolve=>{splash.once('ready-to-show',resolve);splash.once('closed',resolve);setTimeout(resolve,1000);});if(splashShownAt&&!splash.isDestroyed())await new Promise(resolve=>setTimeout(resolve,Math.max(0,3000-(Date.now()-splashShownAt))));if(win.isDestroyed())return;closeSplash();win.show();initUpdates(win);return win;}).catch(()=>{if(win.isDestroyed())return;clearTimeout(timeout);closeSplash();dialog.showErrorBox('Voxora','Não foi possível conectar ao servidor. Verifique sua internet e tente novamente.');win.destroy();});
});
}
module.exports={startDesktop};