'use strict'
const {session,dialog,shell,app,BrowserWindow,desktopCapturer}=require('electron')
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
// 隐私权限:默认全部放行(yo 要求),设置页可逐项关闭,持久化到数据目录 permissions.json
const PERMISSION_DEFAULTS={microphone:true,camera:true,geolocation:true,notifications:true,clipboard:true,screen:true,midi:true,devices:true,display:true}
let permissionState={...PERMISSION_DEFAULTS},permissionFile=null
function initPermissions(home){
  permissionFile=path.join(home,'permissions.json')
  try{
    const saved=JSON.parse(fs.readFileSync(permissionFile,'utf8'))
    for(const k of Object.keys(PERMISSION_DEFAULTS))if(typeof saved[k]==='boolean')permissionState[k]=saved[k]
  }catch{}
}
function getPermissions(){return {...permissionState}}
function setPermission(key,value){
  if(!(key in PERMISSION_DEFAULTS)||typeof value!=='boolean')throw Error('bad permission')
  permissionState[key]=value
  if(permissionFile){
    const tmp=permissionFile+'.tmp'
    fs.writeFileSync(tmp,JSON.stringify(permissionState,null,2))
    fs.renameSync(tmp,permissionFile)
  }
  return getPermissions()
}
function mediaAllowed(details){
  const types=(details&&details.mediaTypes)||(details&&details.mediaType?[details.mediaType]:[])
  if(!types.length)return permissionState.microphone||permissionState.camera
  return types.every(t=>t==='audio'?permissionState.microphone:t==='video'?permissionState.camera:false)
}
function permissionAllowed(p,details){
  if(typeof p!=='string')return false
  if(p.startsWith('clipboard'))return permissionState.clipboard
  switch(p){
    case 'media':return mediaAllowed(details)
    case 'audioCapture':return permissionState.microphone
    case 'videoCapture':return permissionState.camera
    case 'geolocation':return permissionState.geolocation
    case 'notifications':return permissionState.notifications
    case 'display-capture':return permissionState.screen
    case 'midi':case 'midiSysex':return permissionState.midi
    case 'hid':case 'serial':case 'usb':case 'bluetooth':return permissionState.devices
    case 'pointerLock':case 'fullscreen':case 'keyboardLock':case 'window-management':
    case 'local-fonts':case 'idle-detection':case 'storage-access':case 'top-level-storage-access':
      return permissionState.display
    default:return false
  }
}
function installPermissions(s){
  s.setPermissionRequestHandler((_w,p,done,details)=>done(permissionAllowed(p,details)))
  s.setPermissionCheckHandler((_w,p,_origin,details)=>permissionAllowed(p,details))
  s.setDevicePermissionHandler((_w,details)=>permissionAllowed(details&&details.deviceType,details))
  s.on('select-hid-device',(e,details,callback)=>{e.preventDefault();callback(permissionState.devices&&details.deviceList&&details.deviceList[0]?details.deviceList[0].deviceId:'')})
  s.on('select-serial-port',(e,details,callback)=>{e.preventDefault();callback(permissionState.devices&&details.portList&&details.portList[0]?details.portList[0].portId:'')})
  s.on('select-usb-device',(e,details,callback)=>{e.preventDefault();callback(permissionState.devices&&details.deviceList&&details.deviceList[0]?details.deviceList[0].deviceId:'')})
  s.setDisplayMediaRequestHandler(async(_req,callback)=>{
    if(!permissionState.screen)return callback({})
    try{
      const sources=await desktopCapturer.getSources({types:['screen']})
      callback(sources[0]?{video:sources[0]}:{})
    }catch{callback({})}
  },{useSystemPicker:false})
}
function prefs(id){
  if(!stores.has(id)){
    const s=session.fromPartition(id)
    // muse.ai 按 UA 拦未知应用名(发行版 package.json 的 name/version 会进 UA,返回 4xx);统一成纯 Chrome UA
    s.setUserAgent(s.getUserAgent().replace(/\sElectron\/[\d.]+/,'').replace(/\s[^\s/]+\/[\d.]+(?=\sChrome\/)/,''))
    installPermissions(s)
    if(!registered.has(s)){s.on('will-download',onDownload);registered.add(s)}
    stores.set(id,s)
  }
  return {session:stores.get(id),sandbox:true,contextIsolation:true,nodeIntegration:false,devTools:false,webSecurity:true}
}
// 登录链域名不外跳系统浏览器,保持原拦截处理(跳出去登录态也回不到应用内)
const loginHosts=new Set(['accounts.google.com','appleid.apple.com'])
function parseHttp(url){try{const u=new URL(url);return /^https?:$/.test(u.protocol)?u:null}catch{return null}}
function allowedOrigin(u,reader){return origins.includes(u.origin)||(reader&&u.origin==='https://accountscenter.meta.com')}
// 只放行 http/https 到系统默认浏览器;javascript:/file:/登录域名一律不 openExternal
function openExternal(url){
  const u=parseHttp(url)
  if(!u||loginHosts.has(u.hostname))return false
  shell.openExternal(u.href).catch(()=>{})
  return true
}
// external=true 仅账号页(用户点击):站外链接交系统浏览器;reader 后台页保持全拦截,不打扰
function restrict(wc,blocked,reader=false,external=false){
  wc.setWindowOpenHandler(({url})=>{
    // blob:/data: 新窗口多为下载(保存图片/导出zip),转成下载而不是直接 deny 无反应
    if(/^(blob:|data:)/i.test(url||'')){try{wc.downloadURL(url)}catch{};return {action:'deny'}}
    const u=parseHttp(url)
    if(u&&allowedOrigin(u,reader)){
      // 站内/登录链新窗口在当前账号页内打开,不跳系统浏览器;reader 保持 deny
      if(external)wc.loadURL(u.href).catch(()=>{})
      return {action:'deny'}
    }
    if(u&&external&&openExternal(u.href))return {action:'deny'}
    if(u)blocked()
    return {action:'deny'}
  })
  wc.on('will-navigate',e=>{
    if(/^(blob:|data:|about:)/i.test(e.url))return
    if(e.isMainFrame===false)return
    const u=parseHttp(e.url)
    if(u&&allowedOrigin(u,reader))return
    e.preventDefault()
    // 普通 a 点击跳站外:交系统浏览器,应用内页面不被带走
    if(!(u&&external&&openExternal(u.href)))blocked()
  })
  wc.on('will-redirect',e=>{
    if(/^(blob:|data:|about:)/i.test(e.url))return
    if(e.isMainFrame===false)return
    const u=parseHttp(e.url)
    if(u&&allowedOrigin(u,reader))return
    // 服务端重定向不自动开浏览器,避免登录/支付链被带走,保持原拦截
    e.preventDefault();blocked()
  })
}

function isMuse(wc){
  return !wc.isDestroyed()&&/^https:\/\/(www\.)?muse\.ai\//.test(wc.getURL())
}



module.exports={prefs,restrict,isMuse,initPermissions,getPermissions,setPermission}
