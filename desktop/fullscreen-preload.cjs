const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('voxoraFullscreen',{set:enabled=>{if(typeof enabled==='boolean')ipcRenderer.send('voxora:viewer-fullscreen',enabled);},onExit:callback=>{if(typeof callback==='function')ipcRenderer.on('voxora:viewer-exit',()=>callback());}});
