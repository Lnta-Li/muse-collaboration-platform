'use strict'
const {session,dialog,shell,app,BrowserWindow}=require('electron')
const path=require('node:path'),fs=require('node:fs')
const origins=['https://muse.ai','https://www.muse.ai','https://auth.muse.ai','https://www.facebook.com','https://www.instagram.com','https://auth.meta.com']
const stores=new Map()
const registered=new WeakSet() // 每个 session 只挂一次 will-download
const handled=new WeakSet() // 同一个下载项只处理一次
function downloadDir(){for(const k of ['downloads','documents','home']){try{const d=app.getPath(k);if(d&&fs.existsSync(d))return d}catch{}}return app.getPath('home')}
function onDownload(_e,item,wc){
  if(handled.has(item))return
  handled.add(item)
  const win=(wc&&!wc.isDestroyed()&&BrowserWindow.fromWebContents(wc))||BrowserWindow.getFocusedWindow()||BrowserWindow.getAllWindows()[0]
  const name=item.getFilename()||'download'
  const opts={title:'保存文件',defaultPath:path.join(downloadDir(),name)}
  // 必须同步拿到路径并 setSavePath:异步弹框时回调已返回、路径未定,
  // Electron 会按默认流程再弹一个保存框,表现为一次下载弹两次窗
  let filePath
  try{filePath=win&&!win.isDestroyed()?dialog.showSaveDialogSync(win,opts):dialog.showSaveDialogSync(opts)}catch{filePath=undefined}
  if(!filePath){item.cancel();return}
  item.setSavePath(filePath)
  item.once('done',(_ev,state)=>{
    const parent=win&&!win.isDestroyed()?win:undefined
    if(state==='completed'){
      dialog.showMessageBox(parent,{type:'info',title:'下载完成',message:'已保存到：'+filePath,buttons:['打开所在文件夹','确定'],defaultId:1,cancelId:1}).then(x=>{if(x.response===0)shell.showItemInFolder(filePath)}).catch(()=>{})
    }else if(state!=='cancelled'){
      dialog.showMessageBox(parent,{type:'error',title:'下载失败',message:'保存失败（'+state+'）：'+name,buttons:['确定']}).catch(()=>{})
    }
  })
}
function prefs(id){
  if(!stores.has(id)){
    const s=session.fromPartition(id)
    // muse.ai 按 UA 拦未知应用名(发行版 package.json 的 name/version 会进 UA,返回 4xx);统一成纯 Chrome UA
    s.setUserAgent(s.getUserAgent().replace(/\sElectron\/[\d.]+/,'').replace(/\s[^\s/]+\/[\d.]+(?=\sChrome\/)/,''))
    s.setPermissionRequestHandler((_w,_p,done)=>done(false))
    s.setPermissionCheckHandler(()=>false)
    if(!registered.has(s)){s.on('will-download',onDownload);registered.add(s)}
    stores.set(id,s)
  }
  return {session:stores.get(id),sandbox:true,contextIsolation:true,nodeIntegration:false,devTools:false,webSecurity:true}
}
function restrict(wc,blocked,reader=false){
  wc.setWindowOpenHandler(({url})=>{
    // blob:/data: 新窗口多为下载(保存图片/导出zip),转成下载而不是直接 deny 无反应
    if(/^(blob:|data:)/i.test(url||'')){try{wc.downloadURL(url)}catch{};return {action:'deny'}}
    return {action:'deny'}
  })
  for(const event of ['will-navigate','will-redirect'])wc.on(event,e=>{
    if(/^(blob:|data:|about:)/i.test(e.url))return
    const origin=new URL(e.url).origin
    if(e.isMainFrame!==false&&!origins.includes(origin)&&!(reader&&origin==='https://accountscenter.meta.com')){e.preventDefault();blocked()}
  })
}

function isMuse(wc){
  return !wc.isDestroyed()&&/^https:\/\/(www\.)?muse\.ai\//.test(wc.getURL())
}



module.exports={prefs,restrict,isMuse}
