const {app,BrowserWindow,session,shell,dialog}=require('electron');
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