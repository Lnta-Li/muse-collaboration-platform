const {contextBridge,ipcRenderer}=require('electron')
contextBridge.exposeInMainWorld('panel',{
  action:data=>ipcRenderer.invoke('browser-panel',data),
  state:fn=>ipcRenderer.on('panel-state',(_,state)=>fn(state))
})
