const {contextBridge,ipcRenderer}=require('electron')
contextBridge.exposeInMainWorld('browser',{
  command:data=>ipcRenderer.invoke('browser',data),
  status:fn=>ipcRenderer.on('browser-state',(_,state)=>fn(state)),
  overlay:data=>ipcRenderer.invoke('ai-overlay',data)
})
