const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('voxoraFullscreen',{
 set:enabled=>{if(typeof enabled==='boolean')ipcRenderer.send('voxora:viewer-fullscreen',enabled);},
 native:enabled=>typeof enabled==='boolean'?ipcRenderer.invoke('voxora:viewer-native',enabled):Promise.resolve(false),
 onExit:callback=>{if(typeof callback==='function')ipcRenderer.on('voxora:viewer-exit',()=>callback());}
});
ipcRenderer.on('voxora:viewer-exit',()=>{if(document.fullscreenElement)document.exitFullscreen().catch(()=>{});});
