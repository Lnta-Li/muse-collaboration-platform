const {contextBridge,ipcRenderer}=require('electron')
contextBridge.exposeInMainWorld('desk',{
  command:data=>ipcRenderer.invoke('desk',data),
  status:fn=>ipcRenderer.on('workspace',(_,id,state)=>fn(id,state))
})
// 启动主题由主进程经 additionalArguments 传入,首帧前落 data-theme 防闪烁。
try{const t=(process.argv.find(a=>a.startsWith('--app-theme='))||'').slice(12)
 if(t==='light'||t==='dark')document.documentElement.dataset.theme=t}catch{}
