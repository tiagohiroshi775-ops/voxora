const {app,BrowserWindow,session,shell,dialog,desktopCapturer}=require('electron');
const path=require('node:path');
const {initUpdates}=require('./updater.cjs');
const origin='https://voxora-zghs.onrender.com';
function trusted(url){try{return new URL(url).origin===origin}catch{return false}}
app.whenReady().then(()=>{
const ses=session.defaultSession;
ses.setPermissionRequestHandler((wc,p,cb,d)=>cb(trusted(d.requestingUrl||wc.getURL())&&['media','display-capture'].includes(p)));
ses.setPermissionCheckHandler((wc,p,o)=>trusted(o)&&['media','display-capture'].includes(p));
const splash=new BrowserWindow({width:640,height:460,frame:false,resizable:false,center:true,show:false,backgroundColor:'#11131b',webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true}});
let splashShownAt=0;
splash.removeMenu();splash.webContents.on('will-navigate',e=>e.preventDefault());splash.webContents.setWindowOpenHandler(()=>({action:'deny'}));splash.once('ready-to-show',()=>{if(!splash.isDestroyed()){splashShownAt=Date.now();splash.show();}});splash.loadFile(path.join(__dirname,'splash.html')).catch(()=>{if(!splash.isDestroyed())splash.destroy();});
const win=new BrowserWindow({show:false,width:1280,height:800,minWidth:720,minHeight:500,backgroundColor:'#11131b',title:'Voxora',webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true}});
win.removeMenu();
let capturePending=false;
ses.setDisplayMediaRequestHandler(async(request,callback)=>{
 let granted=null;
 if(capturePending||win.isDestroyed()||!request.userGesture||!request.videoRequested||!trusted(request.securityOrigin)||!request.frame||request.frame!==win.webContents.mainFrame){callback(null);return;}
 capturePending=true;
 try{
  const sources=await desktopCapturer.getSources({types:['screen','window'],thumbnailSize:{width:0,height:0}});
  if(!sources.length||win.isDestroyed())return;
  const size=8;let page=0;
  while(!win.isDestroyed()){
   const visible=sources.slice(page*size,(page+1)*size);
   const buttons=['Cancelar',...visible.map((s,i)=>String(page*size+i+1)+'. '+(s.id.startsWith('screen:')?'Tela: ':'Janela: ')+s.name.replace(/[\r\n]/g,' ').slice(0,110))];
   const prev=page>0?buttons.push('Anterior')-1:-1;
   const next=(page+1)*size<sources.length?buttons.push('Mais opções')-1:-1;
   const choice=await dialog.showMessageBox(win,{type:'question',title:'Voxora — Transmitir',message:'Escolha o que deseja compartilhar',detail:'A captura só começa após sua escolha. O áudio do sistema pode incluir outros aplicativos.',buttons,cancelId:0,defaultId:0,noLink:true,checkboxLabel:'Compartilhar também o áudio do sistema',checkboxChecked:false});
   if(choice.response===0)break;
   if(choice.response===prev){page--;continue;}
   if(choice.response===next){page++;continue;}
   const source=visible[choice.response-1];
   if(source&&!win.isDestroyed()&&request.frame===win.webContents.mainFrame&&trusted(win.webContents.getURL()))granted={video:source,...(process.platform==='win32'&&request.audioRequested&&choice.checkboxChecked?{audio:'loopback'}:{})};
   break;
  }
 }catch(error){console.error('Display capture selection failed:',error.message);}
 finally{capturePending=false;try{callback(granted);}catch(error){console.error('Display capture request ended:',error.message);}}
});
// HTML fullscreen must expand the native Electron window as well.
let htmlFullscreenOwned=false;
win.webContents.on('enter-html-full-screen',()=>{if(!win.isDestroyed()&&!win.isFullScreen()){htmlFullscreenOwned=true;win.setFullScreen(true);}});
win.webContents.on('leave-html-full-screen',()=>{if(!win.isDestroyed()&&htmlFullscreenOwned){htmlFullscreenOwned=false;win.setFullScreen(false);}});win.webContents.on('will-navigate',(e,url)=>{if(!trusted(url))e.preventDefault()});
win.webContents.setWindowOpenHandler(({url})=>{if(/^https:\/\//i.test(url))shell.openExternal(url).catch(()=>{});return {action:'deny'}});
let loaded=false;
const closeSplash=()=>{if(!splash.isDestroyed())splash.destroy();};
const timeout=setTimeout(()=>{if(!loaded&&!win.isDestroyed()){closeSplash();dialog.showErrorBox('Voxora','Não foi possível conectar ao servidor. Verifique sua internet e abra o aplicativo novamente.');win.destroy();}},30000);
win.once('closed',()=>{clearTimeout(timeout);closeSplash();});
win.loadURL(origin).then(async()=>{if(win.isDestroyed())return;loaded=true;clearTimeout(timeout);if(!splash.isDestroyed()&&!splashShownAt)await new Promise(resolve=>{splash.once('ready-to-show',resolve);splash.once('closed',resolve);setTimeout(resolve,1000);});if(splashShownAt&&!splash.isDestroyed())await new Promise(resolve=>setTimeout(resolve,Math.max(0,3000-(Date.now()-splashShownAt))));if(win.isDestroyed())return;closeSplash();win.show();initUpdates(win);}).catch(()=>{if(win.isDestroyed())return;clearTimeout(timeout);closeSplash();dialog.showErrorBox('Voxora','Não foi possível conectar ao servidor. Verifique sua internet e tente novamente.');win.destroy();});
});app.on('window-all-closed',()=>app.quit());