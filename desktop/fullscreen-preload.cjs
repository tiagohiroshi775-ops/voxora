const {contextBridge,ipcRenderer}=require('electron');
const send=enabled=>ipcRenderer.send('voxora:viewer-fullscreen',enabled);
contextBridge.exposeInMainWorld('voxoraFullscreen',{set:enabled=>{if(typeof enabled==='boolean')send(enabled);},onExit:callback=>{if(typeof callback==='function')ipcRenderer.on('voxora:viewer-exit',()=>callback());}});
// The same DOM fullscreen action used on the web must also expand the native host.
document.addEventListener('fullscreenchange',()=>send(!!document.fullscreenElement));
ipcRenderer.on('voxora:viewer-exit',()=>{if(document.fullscreenElement)document.exitFullscreen().catch(()=>{});});
