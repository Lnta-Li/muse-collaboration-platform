const {contextBridge,ipcRenderer}=require('electron')
contextBridge.exposeInMainWorld('desk',{
  command:data=>ipcRenderer.invoke('desk',data),
  status:fn=>ipcRenderer.on('workspace',(_,id,state)=>fn(id,state))
})
