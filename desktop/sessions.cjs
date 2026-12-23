'use strict'
const {session,dialog,shell,app,BrowserWindow}=require('electron')
const path=require('node:path'),fs=require('node:fs')
const origins=['https://muse.ai','https://www.muse.ai','https://auth.muse.ai','https://www.facebook.com','https://www.instagram.com','https://auth.meta.com']
const stores=new Map()
function downloadDir(){for(const k of ['downloads','documents','home']){try{const d=app.getPath(k);if(d&&fs.existsSync(d))return d}catch{}}return app.getPath('home')}
function onDownload(_e,item,wc){
  const win=(wc&&!wc.isDestroyed()&&BrowserWindow.fromWebContents(wc))||BrowserWindow.getFocusedWindow()||BrowserWindow.getAllWindows()[0]
  const name=item.getFilename()||'download'
  const opts={title:'保存文件',defaultPath:path.join(downloadDir(),name)}
  const show=win&&!win.isDestroyed()?dialog.showSaveDialog(win,opts):dialog.showSaveDialog(opts)
  show.then(r=>{
    if(r.canceled||!r.filePath){item.cancel();return}
    item.setSavePath(r.filePath)
    item.once('done',(_ev,state)=>{
      const parent=win&&!win.isDestroyed()?win:undefined
      if(state==='completed'){
        dialog.showMessageBox(parent,{type:'info',title:'下载完成',message:'已保存到：'+r.filePath,buttons:['打开所在文件夹','确定'],defaultId:1,cancelId:1}).then(x=>{if(x.response===0)shell.showItemInFolder(r.filePath)}).catch(()=>{})
      }else if(state!=='cancelled'){
        dialog.showMessageBox(parent,{type:'error',title:'下载失败',message:'保存失败（'+state+'）：'+name,buttons:['确定']}).catch(()=>{})
      }
    })
  }).catch(()=>{try{item.cancel()}catch{}})
}
function prefs(id){
  if(!stores.has(id)){
    const s=session.fromPartition(id)
    // muse.ai 按 UA 拦未知应用名(发行版 package.json 的 name/version 会进 UA,返回 4xx);统一成纯 Chrome UA
    s.setUserAgent(s.getUserAgent().replace(/\sElectron\/[\d.]+/,'').replace(/\s[^\s/]+\/[\d.]+(?=\sChrome\/)/,''))
    s.setPermissionRequestHandler((_w,_p,done)=>done(false))
    s.setPermissionCheckHandler(()=>false)
    s.on('will-download',onDownload)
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
