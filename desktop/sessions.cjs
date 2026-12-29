'use strict'
const {app,session,dialog,desktopCapturer}=require('electron')
// UA 单一事实源:与内置 Chromium 版本一致的纯 Chrome UA(不带应用名/版本、
// 不带 Electron token——muse.ai 按 UA 拦未知应用名)。
// 关键:session/webContents.setUserAgent 只改主框架 navigator.userAgent 与
// HTTP 请求头,子 frame(跨域 iframe)的 navigator.userAgent 仍是默认 UA
// (带应用名/版本+Electron),与主框架/请求头不一致——验证类 iframe 内读到的
// 就是这份不一致的 UA(本地实测)。app.userAgentFallback 是唯一让主框架、
// 全部子 frame 与请求头一致的入口,必须在 app ready/建窗前设置。
function cleanUserAgent(){
  const platform=process.platform==='darwin'?'Macintosh; Intel Mac OS X 10_15_7'
    :process.platform==='linux'?'X11; Linux x86_64'
    :process.arch==='arm64'?'Windows NT 10.0; ARM64':'Windows NT 10.0; Win64; x64'
  return 'Mozilla/5.0 ('+platform+') AppleWebKit/537.36 (KHTML, like Gecko) Chrome/'
    +(process.versions.chrome||'')+' Safari/537.36'
}
let fallbackInstalled=false
function installUserAgentFallback(){
  if(fallbackInstalled)return app.userAgentFallback
  fallbackInstalled=true
  try{app.userAgentFallback=cleanUserAgent()}catch{}
  return app.userAgentFallback
}
// Accept-Language 与 navigator.languages 对齐(默认只发 app locale 一项,
// 与 JS 侧语言列表不一致):locale + 系统偏好语言,去重保序。
function acceptLanguages(){
  try{
    const list=[app.getLocale(),...(app.getPreferredSystemLanguages?.()||[])].filter(Boolean)
    return [...new Set(list)].join(',')||undefined
  }catch{return undefined}
}
const path=require('node:path'),fs=require('node:fs')
const origins=['https://muse.ai','https://www.muse.ai','https://auth.muse.ai','https://www.facebook.com','https://www.instagram.com','https://auth.meta.com']
const stores=new Map()
let handleDownload
function installDownloads(handler){handleDownload=handler}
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
  if(!Object.hasOwn(PERMISSION_DEFAULTS,key)||typeof value!=='boolean')throw Error('bad permission')
  const next={...permissionState,[key]:value}
  if(permissionFile){
    const tmp=permissionFile+'.tmp'
    fs.writeFileSync(tmp,JSON.stringify(next,null,2))
    fs.renameSync(tmp,permissionFile)
  }
  permissionState=next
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
 s.setPermissionRequestHandler((_wc,p,done,d)=>done(permissionAllowed(p,d)))
 s.setPermissionCheckHandler((_wc,p,_origin,d)=>permissionAllowed(p,d))
 s.setDevicePermissionHandler((_wc,d)=>permissionAllowed(d?.deviceType,d))
 for(const [event,key,field] of [['select-hid-device','deviceList','deviceId'],['select-serial-port','portList','portId'],['select-usb-device','deviceList','deviceId']]){
   s.on(event,(e,d,callback)=>{
     e.preventDefault()
     const items=d[key]||[]
     if(!permissionState.devices||!items.length)return callback('')
     const chosen=dialog.showMessageBoxSync({title:'选择外设',message:'选择允许此次访问的设备',buttons:['取消',...items.map((v,i)=>v.name||v.displayName||v.deviceName||'设备 '+(i+1))],defaultId:0,cancelId:0})
     callback(items[chosen-1]?.[field]||'')
   })
 }
 s.setDisplayMediaRequestHandler(async(req,callback)=>{
   let result={}
   try{
     const f=req.frame
     if(permissionState.screen&&f){
       const sources=await desktopCapturer.getSources({types:['screen'],thumbnailSize:{width:0,height:0}})
       const choice=dialog.showMessageBoxSync({title:'屏幕共享',message:'选择分享给 '+new URL(f.url).hostname+' 的屏幕',detail:'所选屏幕上的所有内容都将可见。',buttons:['取消',...sources.map(s=>s.name)],defaultId:0,cancelId:0})
       if(permissionState.screen&&choice>0&&sources[choice-1]&&!f.detached)result={video:sources[choice-1]}
     }
   }catch{}
   callback(result)
 },{useSystemPicker:false})
}
function prefs(id){
  if(!stores.has(id)){
    const s=session.fromPartition(id)
    // 与 userAgentFallback 同一 UA(全帧一致,见文件头)+ 对齐的 Accept-Language。
    // 不再正则剥默认 UA:子 frame 剥不到,只会造成内外不一致。
    const langs=acceptLanguages()
    if(langs)s.setUserAgent(cleanUserAgent(),langs)
    else s.setUserAgent(cleanUserAgent())
    installPermissions(s)
    s.on('will-download',(event,item,wc)=>{
      if(!handleDownload||!wc||wc.isDestroyed())return event.preventDefault()
      handleDownload(event,item,wc)
    })
    stores.set(id,s)
  }
  return {session:stores.get(id),sandbox:true,contextIsolation:true,nodeIntegration:false,nodeIntegrationInSubFrames:true,devTools:false,webSecurity:true}
}
// 跳转链接统一走内部浏览器(继承成员登录态),不再跳系统浏览器;reader 后台页保持全拦截
function parseHttp(url){try{const u=new URL(url);return /^https?:$/.test(u.protocol)?u:null}catch{return null}}
function allowedOrigin(u,reader){return origins.includes(u.origin)||(reader&&u.origin==='https://accountscenter.meta.com')}
// external=true 仅账号页(用户点击):新窗口/站外跳转交 onExternal 开内部浏览器窗口;reader 保持全拦截,不打扰
function restrict(wc,blocked,reader=false,external=false,onExternal=null){
  wc.setWindowOpenHandler(({url})=>{
    // blob:/data: 新窗口多为下载(保存图片/导出zip),转成下载而不是直接 deny 无反应
    if(!reader&&/^(blob:|data:)/i.test(url||'')){try{wc.downloadURL(url)}catch{};return {action:'deny'}}
    const u=parseHttp(url)
    if(u&&external&&onExternal){onExternal(u.href);return {action:'deny'}}
    if(u)blocked()
    return {action:'deny'}
  })
  wc.on('will-navigate',e=>{
    if(/^(blob:|data:|about:)/i.test(e.url))return
    if(e.isMainFrame===false)return
    const u=parseHttp(e.url)
    if(u&&allowedOrigin(u,reader))return
    e.preventDefault()
    // 普通 a 点击跳站外:开内部浏览器窗口继承成员登录态,应用内页面不被带走
    if(!(u&&external&&onExternal&&onExternal(u.href)))blocked()
  })
  wc.on('will-redirect',e=>{
    if(/^(blob:|data:|about:)/i.test(e.url))return
    if(e.isMainFrame===false)return
    const u=parseHttp(e.url)
    if(u&&allowedOrigin(u,reader))return
    // 服务端重定向不自动开新窗口,避免登录/支付链被带走,保持原拦截
    e.preventDefault();blocked()
  })
}

function isMuse(wc){
  return !wc.isDestroyed()&&/^https:\/\/(www\.)?muse\.ai\//.test(wc.getURL())
}



module.exports={installDownloads,prefs,restrict,isMuse,initPermissions,getPermissions,setPermission,
  cleanUserAgent,installUserAgentFallback,acceptLanguages}
