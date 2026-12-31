'use strict'
const {app,session,dialog,desktopCapturer}=require('electron')
// 浏览器身份单一事实源:默认纯 Chrome UA(不带应用名/版本、不带 Electron
// token——muse.ai 按 UA 拦未知应用名);唯一例外是 Google 登录域名呈现
// Electron 原生 UA(见下文实测根因)。身份必须在 UA 字符串、Client Hints
// 请求头、navigator.userAgentData、navigator.languages/Accept-Language
// 四处一致,任一处自相矛盾都是机器人信号。
// 关键:session/webContents.setUserAgent 只改主框架 navigator.userAgent 与
// HTTP 请求头,子 frame(跨域 iframe)的 navigator.userAgent 仍是默认 UA
// (带应用名/版本+Electron),与主框架/请求头不一致——验证类 iframe 内读到的
// 就是这份不一致的 UA(本地实测)。app.userAgentFallback 是唯一让主框架、
// 全部子 frame 与请求头一致的入口,必须在 app ready/建窗前设置。
// UA 版本必须用 Chrome 的缩减形式 主版本.0.0.0(Chrome 101 起 UA reduction):
// 写完整构建号(156.0.8078.159)是 Electron/Chromium 嵌入式浏览器的典型
// 特征,真 Chrome 的 UA 里永远只有主版本;完整版本只出现在
// sec-ch-ua-full-version-list / getHighEntropyValues 里。
function chromeMajor(){return parseInt(process.versions.chrome,10)||0}
function cleanUserAgent(){
  const platform=process.platform==='darwin'?'Macintosh; Intel Mac OS X 10_15_7'
    :process.platform==='linux'?'X11; Linux x86_64'
    :process.arch==='arm64'?'Windows NT 10.0; ARM64':'Windows NT 10.0; Win64; x64'
  return 'Mozilla/5.0 ('+platform+') AppleWebKit/537.36 (KHTML, like Gecko) Chrome/'
    +chromeMajor()+'.0.0.0 Safari/537.36'
}
// Client Hints:Electron 不在请求里发 sec-ch-ua*(本地实测主/子 frame 导航
// 与子资源全无),而真 Chrome 在每个 https 请求上都发低熵三件套
// (sec-ch-ua / -mobile / -platform)。UA 声称 Chrome 却没有 Client Hints,
// 是 Google 登录拒绝的直接不一致之一。在 session 网络层补齐:不注入任何
// 页面/frame(验证 iframe 零足迹),主 frame、子 frame、子资源、XHR、
// WebSocket 一律同源同值。
// brand 列表必须与 JS 侧 navigator.userAgentData.brands 逐字镜像(本地实测
// Chromium 156:[Not:A-Brand v8, Chromium v156])。绝不在请求头里伪造
// "Google Chrome" brand 而 JS 侧没有——头与 JS 自相矛盾比缺一个 brand
// 更像机器人(Cloudflare/Google 都查这一致性)。GREASE 条目按 Chromium 的
// 公开公式由主版本推导(字符表/版本表轮转),Electron 升级后自动跟随;
// ua-identity-test 在真机上断言请求头 brand == JS brand,公式漂移会被测出。
const GREASE_CHARS=[' ','(',':','-','.','/',')',';','=','?','_']
const GREASE_VERSIONS=['8','99','24']
function clientHintBrands(){
  const major=chromeMajor()
  const grease='Not'+GREASE_CHARS[major%GREASE_CHARS.length]+'A'
    +GREASE_CHARS[(major+1)%GREASE_CHARS.length]+'Brand'
  return [{brand:grease,version:GREASE_VERSIONS[major%GREASE_VERSIONS.length]},
    {brand:'Chromium',version:String(major)}]
}
function clientHintPlatform(){
  return process.platform==='darwin'?'macOS':process.platform==='linux'?'Linux':'Windows'
}
const brandHeader=list=>list.map(b=>'"'+b.brand+'";v="'+b.version+'"').join(', ')
// Google 登录例外(本地实测 2026-12-31):纯 Chrome UA + Chromium brand
// 的身份在 accounts.google.com 输入邮箱点下一步后落 /v3/signin/rejected
// 「无法登录/此浏览器或应用可能不安全」——Google 拒绝的是"声称 Chrome、
// 其它信号却是 Chromium"的浏览器,补齐 sec-ch-ua 也改变不了 JS 侧
// userAgentData 没有 Google Chrome brand 这一事实。多个 Electron 内置
// 浏览器 2026 年的实测一致:登录域名上呈现 Electron 原生 UA(说清自己是
// 什么)可正常进密码步,纯 Chrome 身份(含伪造 brand)一律被拒。
// 故身份按主 frame 域名二选一,全局只有这两套、切换点只有一个:
// - accounts.google.com / accounts.youtube.com 主 frame:Electron 原生
//   UA(请求头 + 主 frame navigator),不发 sec-ch-ua*(与原生一致,
//   JS brand 仍是 Chromium,自洽);
// - 其余一切站点:纯 Chrome UA + 镜像 JS brand 的 sec-ch-ua。
// 离开登录域名(登录后跳回 Gemini/ChatGPT)即切回纯 Chrome。
// 切换发生在主 frame 跨文档导航开始时(wc.setUserAgent 此时不触发
// 重载);首个导航请求的 UA 头由网络层按目标域名同步改写,不等切换生效。
const GOOGLE_SIGNIN_HOSTS=new Set(['accounts.google.com','accounts.youtube.com'])
let nativeUserAgent=''
function googleSigninHost(url){
  try{return GOOGLE_SIGNIN_HOSTS.has(new URL(url).hostname)}catch{return false}
}
const identityByWebContents=new Map() // wc.id -> 当前身份 UA
function identityForRequest(details){
  // 主 frame 导航按目标域名定身份(首个请求也准);子资源/子 frame 跟随
  // 所属标签当前身份。
  if(details.resourceType==='mainFrame')
    return googleSigninHost(details.url)&&nativeUserAgent?nativeUserAgent:cleanUserAgent()
  return identityByWebContents.get(details.webContentsId)||cleanUserAgent()
}
// 只补低熵三件套(真 Chrome 无条件发);高熵 hints(platform-version/arch/
// bitness/model/wow64)真 Chrome 只在站点 Accept-CH 索取后才发,无条件
// 全发反而是特征——Chromium 若原生发了就保留原值(与 JS 高熵值天然一致),
// 仅把带 brand 的两项改写为与 JS 镜像的列表。Electron 身份时不发任何
// sec-ch-ua*(原生即不发,发了反而与 Electron UA 自相矛盾)。
function installIdentityHeaders(s){
  const secChUa=brandHeader(clientHintBrands())
  const fullList=brandHeader(clientHintBrands().map((b,i)=>({
    brand:b.brand,version:i===0?b.version+'.0.0.0':(process.versions.chrome||b.version)})))
  const platform='"'+clientHintPlatform()+'"'
  s.webRequest.onBeforeSendHeaders({urls:['http://*/*','https://*/*']},(details,callback)=>{
    const ua=identityForRequest(details)
    const electronIdentity=!!nativeUserAgent&&ua===nativeUserAgent
    const headers={...details.requestHeaders}
    let hadFullList=false,hadFullVersion=false
    for(const key of Object.keys(headers)){
      const lower=key.toLowerCase()
      if(lower==='user-agent'||lower==='sec-ch-ua'||lower==='sec-ch-ua-mobile'
        ||lower==='sec-ch-ua-platform')delete headers[key]
      else if(lower==='sec-ch-ua-full-version-list'){hadFullList=true;delete headers[key]}
      else if(lower==='sec-ch-ua-full-version'){hadFullVersion=true;delete headers[key]}
      else if(electronIdentity&&lower.startsWith('sec-ch-ua'))delete headers[key]
    }
    headers['User-Agent']=ua
    let secure=false
    try{
      const u=new URL(details.url)
      secure=u.protocol==='https:'||u.hostname==='localhost'
        ||u.hostname==='127.0.0.1'||u.hostname==='[::1]'
    }catch{}
    if(secure&&!electronIdentity){
      headers['sec-ch-ua']=secChUa
      headers['sec-ch-ua-mobile']='?0'
      headers['sec-ch-ua-platform']=platform
      if(hadFullList)headers['sec-ch-ua-full-version-list']=fullList
      if(hadFullVersion)headers['sec-ch-ua-full-version']='"'+(process.versions.chrome||'')+'"'
    }
    callback({requestHeaders:headers})
  })
}
let fallbackInstalled=false
function installUserAgentFallback(){
  if(fallbackInstalled)return app.userAgentFallback
  fallbackInstalled=true
  // 先留存 Electron 原生 UA(Google 登录身份),再把全局兜底设为纯 Chrome:
  // 全部 frame/请求默认纯 Chrome,仅登录域名主 frame 按上文例外切换。
  try{nativeUserAgent=app.userAgentFallback||''}catch{}
  try{app.userAgentFallback=cleanUserAgent()}catch{}
  app.on('web-contents-created',(_event,wc)=>{
    const applyIdentity=url=>{
      const ua=googleSigninHost(url)&&nativeUserAgent?nativeUserAgent:cleanUserAgent()
      identityByWebContents.set(wc.id,ua)
      try{
        if(!wc.isDestroyed()&&wc.getUserAgent()!==ua){
          const langs=acceptLanguages()
          if(langs)wc.setUserAgent(ua,langs)
          else wc.setUserAgent(ua)
        }
      }catch{}
    }
    wc.on('did-start-navigation',e=>{
      if(e.isMainFrame&&!e.isSameDocument)applyIdentity(e.url)
    })
    // 重定向中途 wc.setUserAgent 会让 Electron 45 主进程崩溃(本地实测
    // gemini/signin 302 到 accounts 时 crashpad 断开):重定向只更新
    // 请求头身份映射,页面身份等导航提交后在 did-navigate 里切换
    // (setUserAgent 此时触发一次重载,登录页/回跳页各多刷一次,可接受)。
    wc.on('did-redirect-navigation',e=>{
      if(e.isMainFrame)identityByWebContents.set(wc.id,
        googleSigninHost(e.url)&&nativeUserAgent?nativeUserAgent:cleanUserAgent())
    })
    wc.on('did-navigate',(_e,url)=>applyIdentity(url))
    wc.once('destroyed',()=>identityByWebContents.delete(wc.id))
  })
  return app.userAgentFallback
}
// Accept-Language 与 navigator.languages 对齐(默认只发 app locale 一项,
// 与 JS 侧语言列表不一致):locale + 系统偏好语言,去重保序。
// 实测(Electron 45):navigator.languages 由 app locale + 系统偏好语言
// 原生决定,session.setUserAgent 的 acceptLanguages 参数与 --accept-lang
// 开关都改不了它——所以请求头必须逐字镜像原生列表([zh-CN,zh-Hans-CN,
// en-US] 这类 Windows 写法虽不典型,但 JS 与请求头一致),把请求头改成
// Chrome 典型形态(zh-CN,zh)反而制造 JS/请求头不一致。q 值由 Chromium
// 按序生成。
// navigator.webdriver(false)与 navigator.plugins(5 个 PDF 插件)是
// Chromium 原生值,本地实测与真 Chrome 一致,不注入不改写。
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
    installIdentityHeaders(s)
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
function allowedOrigin(u,reader,extra){return origins.includes(u.origin)||(extra&&extra.includes(u.origin))||(reader&&u.origin==='https://accountscenter.meta.com')}
// external=true 仅账号页(用户点击):新窗口/站外跳转交 onExternal 开内部浏览器窗口;reader 保持全拦截,不打扰
function restrict(wc,blocked,reader=false,external=false,onExternal=null,extraOrigins=null){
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
    if(u&&allowedOrigin(u,reader,extraOrigins))return
    e.preventDefault()
    // 普通 a 点击跳站外:开内部浏览器窗口继承成员登录态,应用内页面不被带走
    if(!(u&&external&&onExternal&&onExternal(u.href)))blocked()
  })
  wc.on('will-redirect',e=>{
    if(/^(blob:|data:|about:)/i.test(e.url))return
    if(e.isMainFrame===false)return
    const u=parseHttp(e.url)
    if(u&&allowedOrigin(u,reader,extraOrigins))return
    // 服务端重定向不自动开新窗口,避免登录/支付链被带走,保持原拦截
    e.preventDefault();blocked()
  })
}

function isMuse(wc){
  return !wc.isDestroyed()&&/^https:\/\/(www\.)?muse\.ai\//.test(wc.getURL())
}



module.exports={installDownloads,prefs,restrict,isMuse,initPermissions,getPermissions,setPermission,
  cleanUserAgent,installUserAgentFallback,acceptLanguages,
  clientHintBrands,clientHintPlatform,installIdentityHeaders,
  googleSigninHost,getNativeUserAgent:()=>nativeUserAgent}
