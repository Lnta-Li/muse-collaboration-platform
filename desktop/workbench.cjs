const {app,Notification,BrowserWindow,WebContentsView,ipcMain,dialog,clipboard,shell,screen,session,Tray,Menu,nativeImage,net}=require('electron')
const {normalizeGeneral,setGeneral,cleanWhitelist,unionWhitelist,loginItemArgs,shouldStartHidden}=require('./app-settings.cjs')
const updater=require('./updater.cjs')
const {popup,warmup:warmupMenu,setTheme:setMenuTheme}=require('./menu.cjs')
const {nativeTheme,safeStorage}=require('electron')
const {Vault,credentials}=require('./vault.cjs')
const {BrowserStore}=require('./browser-store.cjs')
const {RelayClient}=require('./relay-client.cjs')
const {randomUUID,createHash}=require('node:crypto')
const {ICO_SIZES,buildIco,centerCropRect,roundedAlpha,isAppShortcut,shortcutDirs,listShortcuts}=require('./app-icon.cjs')
const {spawn}=require('node:child_process')
const {startAutomation}=require('./automation.cjs')
const winPolicy=require('./window-policy.cjs')
const {MemberViewManager}=require('./member-views.cjs')
const {signIn}=require('./signin.cjs')
const fs=require('node:fs'),path=require('node:path')
const {pathToFileURL}=require('node:url')

// 把文件复制到 Windows 剪贴板(CF_HDROP):Electron clipboard 不支持文件,
// 用 PowerShell WinForms SetFileDropList。路径经环境变量传,不拼命令。
function copyFileToClipboard(filePath){
  return new Promise((resolve,reject)=>{
    const ps=spawn('powershell.exe',['-NoProfile','-STA','-Command',
      "Add-Type -AssemblyName System.Windows.Forms;"+
      "$c=New-Object System.Collections.Specialized.StringCollection;"+
      "[void]$c.Add($env:COLLAB_CLIP_FILE);"+
      "[System.Windows.Forms.Clipboard]::SetFileDropList($c)"],
      {env:{...process.env,COLLAB_CLIP_FILE:filePath},windowsHide:true})
    let err='';ps.stderr.on('data',d=>err+=d)
    ps.on('error',reject)
    ps.on('close',code=>code===0?resolve():reject(Error('复制文件到剪贴板失败: '+err.slice(0,200))))
  })
}
const test=process.argv.includes('--ui-test')
const home=test?process.env.LAB_HOME:path.join(
 process.env.LOCALAPPDATA||path.join(app.getPath('appData'),'..','Local'),
 'MuseCollaborationLab','v1')
if(test && !fs.existsSync(path.join(home,'.isolated-test')))throw Error('Test profile required')
fs.mkdirSync(home,{recursive:true})
// 全局兜底:未捕获异常只记日志不弹系统错误框不崩(窗口关闭后定时推送等竞态)
const logCrash=(kind,e)=>{try{fs.appendFileSync(path.join(home,'error.log'),
 JSON.stringify({at:new Date().toISOString(),kind,error:String(e&&e.stack||e)})+'\n')}catch{}}
process.on('uncaughtException',e=>logCrash('uncaughtException',e))
process.on('unhandledRejection',e=>logCrash('unhandledRejection',e))
const {installDownloads,prefs,restrict,isMuse,initPermissions,getPermissions,setPermission,installUserAgentFallback,installRemoteDragGuard}=require('./sessions.cjs')
installUserAgentFallback() // app ready/建窗前:UA 全帧(主+子 frame+请求头)一致,见 sessions.cjs
installRemoteDragGuard() // 远程页 app-region:drag 中和:拖拽区只由本地外壳定义,见 sessions.cjs
initPermissions(home)
app.setPath('userData',home)
app.setPath('sessionData',home)
app.setAppLogsPath(path.join(home,'logs'))
if(process.platform==='win32')app.setAppUserModelId(winPolicy.APP_USER_MODEL_ID) // 所有顶层窗口同一 ID,任务栏正确分组折叠
// 关闭 Chromium 原生窗口遮挡检测:保活成员页叠在当前页之下、窗口被其它
// 应用遮挡时仍按可见运行,不被判定 occluded 而暂停渲染/连接。进程级开关,
// 必须在 app ready 前设置;节流开启时后台页已 detach,不受影响。
app.commandLine.appendSwitch('disable-features','CalculateNativeWinOcclusion')
app.enableSandbox()
if(!app.requestSingleInstanceLock()){app.quit();return}
const url=pathToFileURL(path.join(__dirname,'workspace.html')).href
const {Accounts}=require('./accounts.cjs')
const {read,portrait,readProvider}=require('./reader.cjs')
const {providerOf,validType,providerName,cleanUserName}=require('./providers.cjs')
const {video,result,remaining,exhausted}=require('./quota.cjs')
const {queue,due,interval,MIN,HOUR}=require('./schedule.cjs')
const members=new Map(),sources=new Map()
let db,win,closing=false,vault,signing=false,relay=null,tray=null,quitting=false
// 主窗口尚未建好时收到的打开请求(托盘点击/二次启动)先记下,建好后补呈现;
// 静默启动时最大化也延后到首次呈现,避免隐藏窗口被 maximize 带出来。
let pendingPresent=false,pendingMaximize=false
// 上次关闭状态：打开的标签及顺序、激活标签、协作中心模式、各标签页面、窗口位置
const stateFile=path.join(home,'ui-state.json')
let ui={opened:[],activeId:null,mode:false,urls:{},window:null,settings:normalizeGeneral(null),fileWhitelist:null}
try{
 const saved=JSON.parse(fs.readFileSync(stateFile,'utf8'))
 if(saved&&typeof saved==='object')ui={...ui,...saved,
  opened:Array.isArray(saved.opened)?saved.opened.filter(id=>typeof id==='string'):[],
  urls:saved.urls&&typeof saved.urls==='object'?saved.urls:{}}
}catch{}
ui.settings=normalizeGeneral(ui.settings)
// 成员视图统一管理器:创建/挂载/层级/可见/尺寸/节流的唯一决定者(见
// member-views.cjs)。这里只注入事实来源与页面工厂,不再有散落的
// active/views/keepAlive 状态;浏览器标签的节流随已应用策略同步。
const memberViews=new MemberViewManager({
 host:()=>win,
 members:()=>[ ...members.values()],
 isLoggedIn:m=>memberLoggedIn(m),
 desiredThrottle:()=>ui.settings.memberThrottle!==false,
 bounds:()=>memberBounds(),
 createView:(m,opts)=>createMemberView(m,opts),
 onAppliedThrottle:on=>{for(const entry of browserWindows.values())for(const t of entry.tabs)
   if(!t.view.webContents.isDestroyed())try{t.view.webContents.setBackgroundThrottling(on)}catch{}}
})
// 静默启动只认开机自启动登录项带的参数(--silent)+开关开着;手动打开无参数,
// 即使开关开着也正常显示窗口。判定在建窗前定型,全程只算一次。
const silentLaunch=shouldStartHidden(process.argv,ui.settings)
// fileWhitelist 为 null 表示尚未迁移(旧版按成员存);迁移在账号库读入后做并集。
if(Array.isArray(ui.fileWhitelist))ui.fileWhitelist=cleanWhitelist(ui.fileWhitelist)
else ui.fileWhitelist=null
let uiTimer=null
function saveUi(now=false){
 const write=()=>{uiTimer=null;try{
   const tmp=stateFile+'.tmp'
   fs.writeFileSync(tmp,JSON.stringify(ui))
   fs.renameSync(tmp,stateFile)
 }catch{}}
 if(now){clearTimeout(uiTimer);write();return}
 if(!uiTimer)uiTimer=setTimeout(write,400)
}
// ===== 通用设置:外观主题 / 关闭按钮动作 / 开机自启动 / 静默启动(持久化在 ui-state.json)=====
// 登录项参数随静默启动开关走:开着带 --silent,关掉不带。查询时两种参数
// 都要认(旧版登录项无参数、开关刚切换未同步时都算已自启),否则会误报关闭。
function loginItemOptions(silent=ui.settings.silentStart){
 return {path:process.execPath,
  args:loginItemArgs(app.isPackaged?[]:[path.join(__dirname,'workbench.cjs')],silent)}
}
function autoLaunchEnabled(){
 if(test)return ui.settings.autoLaunch
 try{
  return !!app.getLoginItemSettings(loginItemOptions(true)).openAtLogin
   ||!!app.getLoginItemSettings(loginItemOptions(false)).openAtLogin
 }catch{return ui.settings.autoLaunch}
}
function generalState(){
 // 非测试时以 Windows 登录项实际状态为准(用户在系统设置里改过也如实显示,不覆盖其选择)。
 return {theme:ui.settings.theme,closeAction:ui.settings.closeAction,
  autoLaunch:autoLaunchEnabled(),silentStart:ui.settings.silentStart,
  floatCorner:ui.settings.floatCorner,appIcon:ui.settings.appIcon,
  memberThrottle:ui.settings.memberThrottle!==false,
  customIconPreview:customIconPreview()}
}

// ===== 程序图标选择:黑色/白色 Muse/自定义图片 =====
// 生效方式:运行中窗口与托盘 setIcon/setImage 立即换;桌面/开始菜单/
// 任务栏固定快捷方式的 IconLocation 指向 userData 里生成的多尺寸 .ico
// (文件名带内容哈希,换图即换路径,绕开 Windows 图标缓存),再通知 Shell
// 刷新。exe 内嵌图标运行时改不了,快捷方式指向 .ico 后显示即同步。
const iconDir=path.join(home,'icons')
const customIconFile=path.join(iconDir,'custom-icon.png')
let currentIcoPath=null
function iconSourcePath(){
 if(ui.settings.appIcon==='custom'&&fs.existsSync(customIconFile))return customIconFile
 if(ui.settings.appIcon==='white')return path.join(__dirname,'assets','icon-white.png')
 return path.join(__dirname,'assets','icon.png')
}
function customIconPreview(){
 try{
  if(!fs.existsSync(customIconFile))return null
  const img=nativeImage.createFromPath(customIconFile)
  return img.isEmpty()?null:img.resize({width:128,height:128}).toDataURL()
 }catch{return null}
}
// 自定义图:居中裁正方形 -> 512 -> 圆角矩形遮罩;内置图本身已是圆角。
function processedIconImage(){
 let img=nativeImage.createFromPath(iconSourcePath())
 if(img.isEmpty())img=nativeImage.createFromPath(path.join(__dirname,'assets','icon.png'))
 if(img.isEmpty())return img
 if(ui.settings.appIcon==='custom'){
  const {width,height}=img.getSize()
  img=img.crop(centerCropRect(width,height)).resize({width:512,height:512})
  const bmp=roundedAlpha(img.toBitmap(),512,512)
  img=nativeImage.createFromBitmap(bmp,{width:512,height:512})
 }
 return img
}
function writeAppIco(img){
 fs.mkdirSync(iconDir,{recursive:true})
 const ico=buildIco(ICO_SIZES.map(size=>({
  size,png:img.resize({width:size,height:size}).toPNG()})))
 const hash=createHash('sha256').update(ico).digest('hex').slice(0,12)
 const file=path.join(iconDir,'app-icon-'+ui.settings.appIcon+'-'+hash+'.ico')
 if(!fs.existsSync(file))fs.writeFileSync(file,ico)
 // 只留当前 .ico,旧的清掉(快捷方式已改指向新文件)
 for(const name of fs.readdirSync(iconDir))
  if(/^app-icon-.*\.ico$/.test(name)&&path.join(iconDir,name)!==file)
   try{fs.unlinkSync(path.join(iconDir,name))}catch{}
 currentIcoPath=file
 return file
}
function updateShortcutIcons(ico){
 let found=0;const updated=[]
 for(const lnk of listShortcuts(shortcutDirs())){
  let link
  try{link=shell.readShortcutLink(lnk)}catch{continue}
  if(!isAppShortcut(path.basename(lnk),link.target,process.execPath))continue
  found++
  if(link.icon&&link.icon.toLowerCase()===ico.toLowerCase())continue
  try{
   shell.writeShortcutLink(lnk,'update',{icon:ico,iconIndex:0})
   const now=new Date();fs.utimesSync(lnk,now,now)
   updated.push(lnk)
  }catch(e){logCrash('updateShortcutIcons',e)}
 }
 return {found,updated}
}
// 通知 Shell 刷新图标缓存(ie4uinit -show),桌面/开始菜单/任务栏固定
// 图标随即重绘;不杀 explorer。任务栏固定项偶尔仍要等 Shell 下次刷新
// 或重新固定,这是 Windows 图标缓存的限制。
function refreshShellIcons(){
 if(process.platform!=='win32'||process.env.LAB_ICON_SHORTCUT_DIRS)return
 try{
  spawn('ie4uinit.exe',['-show'],{windowsHide:true,stdio:'ignore'}).unref()
 }catch{}
}
function applyAppIcon(){
 try{
  const img=processedIconImage()
  if(img.isEmpty())return {ok:false,message:'图标图片读取失败'}
  const winIcon=img.resize({width:256,height:256})
  for(const w of BrowserWindow.getAllWindows())
   if(!w.isDestroyed())try{w.setIcon(winIcon)}catch{}
  if(tray&&!tray.isDestroyed())
   try{tray.setImage(img.resize({width:32,height:32}))}catch{}
  const ico=writeAppIco(img)
  fs.writeFileSync(path.join(iconDir,'.applied'),ui.settings.appIcon)
  const sc=updateShortcutIcons(ico)
  if(sc.updated.length)refreshShellIcons()
  return {ok:true,ico,shortcutsFound:sc.found,shortcutsUpdated:sc.updated.length}
 }catch(e){logCrash('applyAppIcon',e);return {ok:false,message:'图标应用失败，请重试'}}
}
function currentWindowIcon(){
 return currentIcoPath&&fs.existsSync(currentIcoPath)
  ?currentIcoPath:path.join(__dirname,'assets','app.ico')
}
function applyTheme(){
 // themeSource 驱动全部窗口的 prefers-color-scheme 与 light-dark():
 // 协作中心/设置(workspace.css)、浏览器外壳(browser.css)、面板(panel.html)、右键菜单(menu.html)。
 try{nativeTheme.themeSource=ui.settings.theme}catch{}
 setMenuTheme(ui.settings.theme)
 // 实测 nativeTheme.themeSource 不驱动渲染进程 prefers-color-scheme,
 // 故显式下发 data-theme 到协作中心/浏览器外壳/面板/菜单(见各 CSS)。
 notify('',{theme:ui.settings.theme})
 for(const b of browserWindows.values())if(!b.win.isDestroyed()){sendTo(b,{theme:ui.settings.theme});fitBrowser(b)}
 pushPanel()
}
function applyAutoLaunch(value){
 if(test)return // 隔离测试不碰真实登录项
 app.setLoginItemSettings({openAtLogin:!!value,...loginItemOptions()})
}
// 静默启动开关切换:自启动已开时立刻把登录项参数同步成新状态;
// 自启动没开时只记开关,下次打开自启动时按开关带参数,不擅自创建登录项。
function applySilentStart(){
 if(test)return
 if(autoLaunchEnabled())app.setLoginItemSettings({openAtLogin:true,...loginItemOptions()})
}
// 启动时自愈:登录项已存在但参数与当前静默开关不一致(旧版升级、开关在
// 程序外被改等)时同步参数;登录项不存在则不创建,尊重用户在系统里的选择。
function syncLoginItemArgs(){
 if(test)return
 try{
  const desired=!!app.getLoginItemSettings(loginItemOptions()).openAtLogin
  if(!desired&&autoLaunchEnabled())
   app.setLoginItemSettings({openAtLogin:true,...loginItemOptions()})
 }catch(e){logCrash('syncLoginItemArgs',e)}
}
function quitApp(){quitting=true;presentMain();app.quit()}
// ===== 检查更新:GitHub Releases 核对,蓝点只提示一次,下载覆盖更新 =====
let updateDecision=null,updateChecking=null
// V1.7.27:更新安装是主进程后台任务,不再让渲染层 await 整个下载过程
// (旧版全局 busy 锁死界面、无进度无取消)。job 状态随 updateState 推送,
// 离开/回到关于页都能恢复显示;下载/校验/解压全异步,界面始终可操作。
let updateJob={phase:'idle',latest:null,received:0,total:0,percent:null,
 speed:0,message:'',cancellable:false}
let updateAbort=null,updateChild=null,updateJobPushAt=0
// 上次覆盖更新结果:成功/失败都在关于页明说,不静默;读后删除结果文件,
// 并清理 AppData 更新暂存与发行版目录里旧版遗留的 .update-* 目录
// (项目规则:只留最终版,过程历史版本不留)。
try{
 const updDir=path.join(home,'update')
 const resultFile=path.join(updDir,'update-result.json')
 if(fs.existsSync(resultFile)){
  const r=JSON.parse(fs.readFileSync(resultFile,'utf8').replace(/^\ufeff/,''))
  updateJob={...updateJob,phase:r.ok?'idle':'error',latest:r.version||null,
   message:r.ok?('已更新到 '+updater.versionLabel(r.version))
    :('上次更新失败，已回退到当前版本：'+(r.message||'未知原因')+'（详情见 update/update.log）')}
  fs.rmSync(resultFile,{force:true})
 }
 for(const name of fs.existsSync(updDir)?fs.readdirSync(updDir):[])
  if(/^(release\.zip(\.part)?|extracted|apply-update\.ps1|update-ready\.txt|update-config\.json|backup-|helper-)/.test(name))
   fs.rmSync(path.join(updDir,name),{recursive:true,force:true})
 if(app.isPackaged){
  const parent=path.dirname(path.dirname(process.execPath))
  for(const name of fs.readdirSync(parent))
   if(/^\.update-(staged|backup)-/.test(name)||/^\.muse-update-(staging|backup)-/.test(name))
    fs.rmSync(path.join(parent,name),{recursive:true,force:true})
 }
}catch(e){logCrash('updateResult',e)}
function setUpdateJob(patch,force){
 updateJob={...updateJob,...patch,
  cancellable:updater.isUpdateCancellable(patch.phase||updateJob.phase)}
 const now=Date.now()
 if(force||now-updateJobPushAt>=200){updateJobPushAt=now;pushUpdateState()}
}
function updateState(){
 return {current:updater.versionLabel(app.getVersion()),
  decision:updateDecision,dot:updater.shouldShowDot(ui,updateDecision),
  job:{...updateJob}}
}
function pushUpdateState(){notify('',{update:updateState()})}
// 检查更新通道:V1.7.25 起主通道走非 API 路径(latest 重定向/atom),
// 不受未认证 API 60次/小时/IP 限流;只有发现新版才取资产,API 失败
// 回退 expanded_assets 页面。错误区分限流/网络,不裸抛 HTTP 码。
function httpsGetText(url,opts){
 const o=opts||{}
 // Electron net 走系统代理/证书存储,不同设备代理环境下检查更新也能通;
 // 不跟随重定向(latest 通道要读 302 Location)。
 if(net&&net.fetch){
  return (async()=>{
   const ctrl=new AbortController()
   const timer=setTimeout(()=>ctrl.abort(),o.timeout||20000)
   try{
    const res=await net.fetch(url,{redirect:'manual',signal:ctrl.signal,
     headers:{'User-Agent':updater.userAgent(app.getVersion()),...(o.headers||{})}})
    const headers={}
    res.headers.forEach((v,k)=>{headers[k.toLowerCase()]=v})
    let body=await res.text()
    if(body.length>2e6)body=body.slice(0,2e6)
    return {status:res.status,headers,body}
   }catch(e){
    if(e.name==='AbortError')throw Object.assign(Error('timeout'),{code:'ETIMEDOUT'})
    throw e
   }finally{clearTimeout(timer)}
  })()
 }
 const https=require('node:https')
 return new Promise((resolve,reject)=>{
  const req=https.get(url,{headers:{'User-Agent':updater.userAgent(app.getVersion()),
   ...(o.headers||{})},timeout:o.timeout||20000},res=>{
   let body='';res.setEncoding('utf8')
   res.on('data',c=>{body+=c;if(body.length>2e6)req.destroy(Error('response too large'))})
   res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body}))
  })
  req.on('timeout',()=>req.destroy(Object.assign(Error('timeout'),{code:'ETIMEDOUT'})))
  req.on('error',reject)
 })
}
// 最新稳定版 tag:latest 302 Location 为准;失败回退 atom 取最高版本
async function fetchLatestTag(){
 let firstErr=null
 try{
  const r=await httpsGetText(updater.LATEST_URL)
  const tag=updater.parseLatestTag(r.headers.location)
  if(tag)return tag
  if(r.status===404)return null
  firstErr=updater.classifyHttpError(r.status,r.headers,r.body)
 }catch(e){firstErr=updater.classifyNetworkError(e)}
 try{
  const r=await httpsGetText(updater.ATOM_URL)
  if(r.status===200){
   const tags=updater.parseAtomTags(r.body).filter(t=>updater.parseVersion(t))
   if(tags.length)return tags.sort((a,b)=>updater.compareVersion(b,a))[0]
   return null
  }
  throw Object.assign(Error('atom http'),{classified:updater.classifyHttpError(r.status,r.headers,r.body)})
 }catch(e){
  const c=e.classified||updater.classifyNetworkError(e)
  throw Object.assign(Error(c.message),{classified:c,firstErr})
 }
}
// 新版资产:API 按 tag 取(精确大小+digest),限流/失败回退 expanded_assets
async function fetchReleaseAsset(tag){
 let apiErr=null
 try{
  const r=await httpsGetText(updater.apiReleaseByTagUrl(tag),
   {headers:{Accept:'application/vnd.github+json'}})
  if(r.status===200){
   const asset=updater.pickReleaseAsset(JSON.parse(r.body))
   if(asset)return asset
  }else apiErr=updater.classifyHttpError(r.status,r.headers,r.body)
 }catch(e){apiErr=updater.classifyNetworkError(e)}
 try{
  const r=await httpsGetText(updater.expandedAssetsUrl(tag))
  if(r.status===200){
   const asset=updater.pickReleaseAsset({assets:updater.parseExpandedAssets(r.body)})
   if(asset)return asset
  }
 }catch{}
 if(apiErr)throw Object.assign(Error(apiErr.message),{classified:apiErr})
 return null
}
async function checkForUpdate(){
 if(updateChecking)return updateChecking
 updateChecking=(async()=>{
  const current=app.getVersion()
  try{
   const tag=await fetchLatestTag()
   if(!tag||updater.compareVersion(tag,current)<=0){
    // 已是最新/无发行版:零 API 调用,限流不再影响日常检查
    updateDecision=updater.decideFromTag(current,tag,null)
   }else{
    try{
     const asset=await fetchReleaseAsset(tag)
     updateDecision=updater.decideFromTag(current,tag,asset)
    }catch(e){
     const c=e.classified||updater.classifyNetworkError(e)
     updateDecision={status:'no-asset',current:updater.versionLabel(current),
      latest:updater.versionLabel(tag),
      message:'发现新版本 '+updater.versionLabel(tag)+'，但资产信息获取失败（'
       +c.message+'），稍后点「检查更新」重试'}
    }
   }
  }catch(e){
   const c=e.classified||updater.classifyNetworkError(e)
   updateDecision={status:'error',current:updater.versionLabel(current),
    message:'检查更新失败：'+c.message}
  }
  pushUpdateState()
  return updateState()
 })()
 try{return await updateChecking}finally{updateChecking=null}
}
function markUpdateSeen(){
 if(updateDecision&&updateDecision.latest){
  const next=updater.markSeen(ui,updateDecision)
  if(next.updateSeenVersion!==ui.updateSeenVersion){ui.updateSeenVersion=next.updateSeenVersion;saveUi(true)}
 }
 pushUpdateState()
 return updateState()
}
function cancelUpdate(){
 if(!updater.isUpdateCancellable(updateJob.phase))
  return {ok:false,message:updater.isUpdateActive(updateJob.phase)
   ?'更新已进入覆盖阶段，不能取消':'当前没有正在进行的更新下载',...updateState()}
 if(updateAbort)updateAbort.abort()
 if(updateChild){try{updateChild.kill()}catch{}}
 return {ok:true,message:'正在取消更新…',...updateState()}
}
async function runUpdateJob(d){
 const installDir=path.dirname(process.execPath)
 const exeName=path.basename(process.execPath)
 const workDir=path.join(home,'update')
 const zipPath=path.join(workDir,'release.zip')
 const logFile=path.join(workDir,'update.log')
 const fsp=fs.promises
 updateAbort=new AbortController()
 const signal=updateAbort.signal
 const cancelled=()=>signal.aborted
 let stagingDir=null,helperDir=null,helperReady=false
 try{
  await fsp.mkdir(workDir,{recursive:true})
  // 预检:磁盘/可写/模式,下载前就报人话错误,不白下 146MB
  // 余量含 zip+解压暂存+旧版备份+独立 helper 副本(新版 exe 一份)
  const need=(d.asset.size||150*1048576)*4
  const pre=await updater.preflightUpdate({installDir,workDir,needBytes:need})
  if(!pre.ok)throw Object.assign(Error(pre.errors[0]),{human:true})
  const parent=path.dirname(installDir)
  const stamp=Date.now()
  // rename 模式:暂存与安装同卷相邻目录,覆盖是目录改名(快且原子);
  // copy 模式(父目录只读):暂存/备份在 AppData,逐文件拷贝覆盖。
  // 暂存都是过程文件,成功/失败必清理,发行版目录只留最终版。
  stagingDir=pre.mode==='rename'
   ?path.join(parent,'.muse-update-staging-'+stamp)
   :path.join(workDir,'extracted')
  const backupDir=pre.mode==='rename'
   ?path.join(parent,'.muse-update-backup-'+stamp)
   :path.join(workDir,'backup-'+stamp)
  // 下载:流式异步 + 进度推送 + 可取消 + 断点续传/重试
  setUpdateJob({phase:'downloading',latest:d.latest,received:0,
   total:d.asset.size||0,percent:d.asset.size?0:null,speed:0,
   message:'正在下载 '+d.latest+' 发行版…'},true)
  await updater.downloadToFile(d.asset.url,zipPath,{
   headers:{'User-Agent':updater.userAgent(app.getVersion())},
   total:d.asset.size||0,signal,
   onProgress:pr=>setUpdateJob({phase:'downloading',received:pr.received,
    total:pr.total,percent:pr.percent,speed:pr.speed})})
  // 校验:大小 + GitHub digest(SHA256,有则必验),流式哈希不阻塞
  setUpdateJob({phase:'verifying',percent:100,speed:0,
   message:'下载完成，正在校验文件完整性…'},true)
  const stat=await fsp.stat(zipPath)
  if(d.asset.size&&stat.size!==d.asset.size)
   throw Object.assign(Error('下载文件大小不符（'+stat.size+' / '+d.asset.size+'），已中止更新，程序未改动'),{human:true})
  if(d.asset.digest){
   const hash=await updater.hashFile(zipPath,signal)
   if(hash.toLowerCase()!==String(d.asset.digest).toLowerCase())
    throw Object.assign(Error('下载文件 SHA256 校验不通过，已中止更新，程序未改动'),{human:true})
  }
  if(cancelled())throw Object.assign(Error('已取消'),{code:'UPDATE_CANCELLED'})
  // 解压:原生 Node ZIP(UTF-8 文件名/ZIP64/长路径),不依赖 PowerShell
  setUpdateJob({phase:'extracting',message:'校验通过，正在解压发行包…'},true)
  await fsp.rm(stagingDir,{recursive:true,force:true})
  await updater.extractZip(zipPath,stagingDir,{signal}).catch(e=>{
   if(e.code==='UPDATE_CANCELLED')throw e
   const human=updater.humanFsError(e,'解压发行包')
   throw Object.assign(Error(human||('发行包解压失败：'+String(e.message||e)+'，已中止更新，程序未改动')),{human:true})
  })
  if(cancelled())throw Object.assign(Error('已取消'),{code:'UPDATE_CANCELLED'})
  const findRoot=async dir=>{
   try{
    await fsp.access(path.join(dir,exeName))
    await fsp.access(path.join(dir,'resources','app','package.json'))
    return dir
   }catch{}
   for(const e of await fsp.readdir(dir,{withFileTypes:true}))
    if(e.isDirectory()){const r=await findRoot(path.join(dir,e.name));if(r)return r}
   return null
  }
  const newRoot=await findRoot(stagingDir)
  if(!newRoot)throw Object.assign(Error('发行包结构不符（未找到程序文件），已中止更新，程序未改动'),{human:true})
  try{
   const pkg=JSON.parse(await fsp.readFile(path.join(newRoot,'resources','app','package.json'),'utf8'))
   if(updater.compareVersion(pkg.version,d.latest)!==0)
    throw Object.assign(Error('发行包版本 '+pkg.version+' 与目标 '+d.latest+' 不符，已中止更新，程序未改动'),{human:true})
  }catch(e){
   if(e.human)throw e
   throw Object.assign(Error('发行包校验失败：'+String(e.message||e)+'，已中止更新，程序未改动'),{human:true})
  }
  // 覆盖:独立后台 helper——暂存新版 exe+运行时+暂存版 updater 代码
  // 复制到 AppData 更新目录(安装/暂存目录之外)以 Node 模式启动。
  // 绝不从安装目录启动:Windows 不许改名含运行中 exe 的目录,
  // V1.7.31 就是这样恒 EPERM/EBUSY 失败。helper 就绪后前台退出,
  // helper 等进程完全退出再同路径同名替换并重启新版,快捷方式/
  // 任务栏/开始菜单指向不变;失败回退旧版并重启旧版。
  // 不经 PowerShell/脚本文件/执行策略,中文与空格路径全程 Unicode;
  // 配置走 UTF-8 JSON 文件,等 ready 标记再退出避免竞态。
  setUpdateJob({phase:'staging',message:'正在准备后台更新程序，程序马上重启…'},true)
  const readyFile=path.join(workDir,'update-ready.txt')
  const resultFile=path.join(workDir,'update-result.json')
  const configFile=path.join(workDir,'update-config.json')
  await fsp.rm(readyFile,{force:true}).catch(()=>{})
  await fsp.rm(resultFile,{force:true}).catch(()=>{})
  await fsp.writeFile(configFile,JSON.stringify({pid:process.pid,installDir,
   newDir:newRoot,backupDir,exeName,logFile,readyFile,resultFile,
   expectedVersion:d.latest,mode:pre.mode,
   cleanupPaths:[zipPath,zipPath+'.part',stagingDir]}),'utf8')
  const helper=await updater.prepareHelper(
   {installDir,newDir:newRoot,exeName,workDir,stamp}).catch(e=>{
    const human=e.human?e.message:updater.humanFsError(e,'准备后台更新程序')
    throw Object.assign(Error(human
     ||('后台更新程序准备失败：'+String(e.message||e)+'，已中止更新，程序未改动，可重试')),{human:true})
   })
  helperDir=helper.helperDir
  const {spawn}=require('node:child_process')
  const child=spawn(helper.helperExe,
   ['-e','require(process.argv[1]).runApplyHelper(process.argv[2])',
    helper.helperUpdater,configFile],
   {detached:true,stdio:'ignore',windowsHide:true,cwd:workDir,
    env:{...process.env,ELECTRON_RUN_AS_NODE:'1'}})
  updateChild=child
  child.unref()
  let ready=false
  for(let i=0;i<75&&!ready;i++){
   await new Promise(r=>setTimeout(r,200))
   ready=await fsp.access(readyFile).then(()=>true).catch(()=>false)
  }
  if(!ready){
   try{child.kill()}catch{}
   throw Object.assign(Error('后台更新程序未能启动（可能被杀毒软件拦截），已中止更新，程序未改动，可重试或把程序文件夹加入杀毒白名单'),{human:true})
  }
  helperReady=true
  setUpdateJob({phase:'restarting',
   message:'更新已下载校验完成，程序将重启并覆盖到 '+d.latest},true)
  // 保存状态后退出;单实例锁随进程退出释放,helper 等 pid 完全退出
  // 才替换,新版重启时锁已空。宽限后未退 helper 会关闭前台进程。
  setTimeout(()=>{quitting=true;captureUi();saveUi(true)
   try{app.releaseSingleInstanceLock()}catch{}
   app.quit()},600)
 }catch(e){
  // 取消/失败都清半成品,程序未改动,可重试
  await fsp.rm(zipPath,{force:true}).catch(()=>{})
  await fsp.rm(zipPath+'.part',{force:true}).catch(()=>{})
  if(stagingDir)await fsp.rm(stagingDir,{recursive:true,force:true}).catch(()=>{})
  // helper 未就绪就失败时其副本可清;已就绪则它在运行,留待新版启动清理
  if(helperDir&&!helperReady)await fsp.rm(helperDir,{recursive:true,force:true}).catch(()=>{})
  if(cancelled()||e.code==='UPDATE_CANCELLED'||e.name==='AbortError'){
   setUpdateJob({phase:'cancelled',speed:0,
    message:'已取消更新，下载的半成品已清理，程序未改动'},true)
  }else{
   const human=e.human?e.message:updater.humanFsError(e,'更新')
   const c=e.classified||(!human&&updater.classifyNetworkError(e))
   setUpdateJob({phase:'error',speed:0,
    message:human||('更新失败：'+(c?c.message:String(e.message||e))+'，程序未改动，可重试')},true)
  }
 }finally{
  updateAbort=null;updateChild=null
 }
}
function installUpdate(){
 const d=updateDecision
 if(updater.isUpdateActive(updateJob.phase))
  return {ok:true,started:true,message:'更新正在进行中',...updateState()}
 if(!d||d.status!=='update-available'||!d.asset)
  return {ok:false,message:'没有可安装的更新，请先检查更新',...updateState()}
 if(!app.isPackaged)
  return {ok:false,message:'当前是源码/开发模式运行，不能覆盖更新；请用发行版程序更新',...updateState()}
 // 后台启动,立即返回:渲染层不等待、不锁界面,进度经推送到达
 runUpdateJob(d).catch(e=>logCrash('updateJob',e))
 return {ok:true,started:true,message:'开始下载 '+d.latest+'，可继续使用程序',...updateState()}
}
// 托盘图标与程序同生命周期:启动就创建,前台/后台/静默启动全程常驻,
// 只在真正退出(will-quit)时销毁。旧版只在点关闭按钮隐藏时才创建,
// 导致程序刚打开时右下角没有图标,点一次关闭才出现。
function ensureTray(){
 if(tray&&!tray.isDestroyed())return tray
 try{
  let icon=processedIconImage()
  if(!icon.isEmpty())icon=icon.resize({width:32,height:32})
  tray=new Tray(icon.isEmpty()?path.join(__dirname,'assets','icon.png'):icon)
  tray.setToolTip('多AI协作平台')
  tray.setContextMenu(Menu.buildFromTemplate([
    {label:'打开多AI协作平台',click:()=>presentMain()},
    {type:'separator'},
    {label:'退出',click:()=>quitApp()}
  ]))
  tray.on('click',()=>presentMain())
  tray.on('double-click',()=>presentMain())
 }catch(e){logCrash('ensureTray',e);tray=null}
 return tray
}
function destroyTray(){
 try{if(tray&&!tray.isDestroyed())tray.destroy()}catch{}
 tray=null
}
function museUrl(u){
 try{
   const x=new URL(u)
   if(x.origin!=='https://muse.ai'||x.username||x.password||/^\/(auth|login|oauth|reset|verify)(\/|$)/i.test(x.pathname))return null
   for(const key of [...x.searchParams.keys()])if(/token|password|secret|signature|^code$|session|^state$/i.test(key))x.searchParams.delete(key)
   if(/token|password|secret|signature|code=/i.test(x.hash))x.hash=''
   return x.href
 }catch{return null}
}
function providerUrl(m,u){
  if(!m||(m.type||'muse')==='muse')return museUrl(u)
  try{
    const x=new URL(u),provider=providerOf(m.type)
    if(!provider.origins.includes(x.origin)||x.username||x.password)return null
    if(/auth\.openai\.com|accounts\.google\.com/.test(x.origin))return null
    for(const key of [...x.searchParams.keys()])if(/token|password|secret|signature|^code$|session|^state$/i.test(key))x.searchParams.delete(key)
    if(/token|password|secret|signature|code=/i.test(x.hash))x.hash=''
    return x.href
  }catch{return null}
}
const faviconCacheData={}
function providerAvatar(m){
  const icon=providerOf(m.type).icon
  if(!icon)return null
  if(!(icon in faviconCacheData)){
    try{faviconCacheData[icon]='data:image/png;base64,'+fs.readFileSync(path.join(__dirname,'assets',icon)).toString('base64')}
    catch{faviconCacheData[icon]=null}
  }
  return faviconCacheData[icon]
}
// 头像单一数据源:真实头像(Muse blob / ChatGPT·Gemini 用户头像)优先,
// 未登录/未读到时 ChatGPT/Gemini 用网站图标占位,Muse 无头像返回 null
// (界面显示名字首字)。卡片/标签页/浏览器主页/设置全部消费这里。
// 真实头像版本标记单一判定:Gemini 旧 provider-v1 存的是账号按钮的
// 装饰圆环(V1.7.48 修复选图),一律作废不显示、启动即重读;新照片存
// provider-v2,确认默认头像存 provider-v2-none(6 小时内不重复补读)。
// ChatGPT 头像逻辑不变,provider-v1 仍有效;Muse 为 muse-blob-v2。
function hasRealAvatar(m){
  if(!m||!m.avatar)return false
  const kind=m.snapshot?.avatarKind
  if(m.type==='gemini')return kind==='provider-v2'
  if(m.type==='chatgpt')return kind==='provider-v1'||kind==='provider-v2'
  return kind==='muse-blob-v2'
}
function memberAvatar(m){
  if(!m)return null
  if(hasRealAvatar(m))return m.avatar
  if(m.type&&m.type!=='muse')return providerAvatar(m)
  return null
}
function captureUi(){
 for(const [id,v] of memberViews.views){
   if(v.webContents.isDestroyed())continue
   const u=providerUrl(members.get(id),v.webContents.getURL())
   if(u)ui.urls[id]=u
 }
 if(win&&!win.isDestroyed())ui.window={...win.getBounds(),maximized:win.isMaximized()||pendingMaximize}
}
const {Downloads}=require('./downloads.cjs')
const {AccountAlerts}=require('./alerts.cjs')
const downloadOps=new Set(['downloads','chooseFolder','askDownload','openDownloads','clearDownloads','reveal','openFile','removeDownload','pauseDownload','cancelDownload'])
let downloads,downloadTimer
function updateDownloads(event){
 if(closing)return
 if(event)notify('',{downloadEvent:event})
 if(!downloadTimer)downloadTimer=setTimeout(()=>{
   downloadTimer=null
   if(closing)return
   const state=downloads.state()
   notify('',{downloads:state})
   for(const entry of browserWindows.values())entry.send({downloads:state})
   pushPanel()
 },180)
}
function presentMain(){
 if(!win||win.isDestroyed()){pendingPresent=true;return}
 pendingPresent=false
 if(win.isMinimized())win.restore()
 win.show();try{win.moveTop()}catch{};win.focus()
 if(pendingMaximize){pendingMaximize=false;win.maximize()}
}
function activateMember(id){
 if(closing||!win||win.isDestroyed()||!members.has(id)||members.get(id).hidden)return
 presentMain()
 notify(id,{activate:true})
}
const alerts=new AccountAlerts({
 enabled:id=>!closing&&getPermissions().notifications&&!members.get(id)?.hidden&&
    (memberViews.activeId!==id||!win.isFocused()||win.isMinimized()),
 focus:activateMember,
 show:(id,kind,click)=>{
   if(!Notification.isSupported())return
   const n=new Notification({title:displayName(members.get(id)),body:kind==='complete'?'任务已完成 · 点击查看':'有新消息 · 点击查看',icon:iconSourcePath()})
   n.on('click',click)
   n.on('failed',()=>notify('',{error:'请检查 Windows 通知设置'}))
   n.show()
   return n
 }
})
function incoming(m,kind,count=true){
 if(m.hidden||closing)return
 if(m.id!==memberViews.activeId||!win.isFocused()||win.isMinimized())notify(m.id,{unread:count})
 alerts.receive(m.id,kind)
}
const titleCounts=new Map()
const loginFixture=test?pathToFileURL(path.join(__dirname,'login-test.html')).href:null
const safe={sandbox:true,contextIsolation:true,nodeIntegration:false,devTools:false,webSecurity:true}
function notify(id,state){
 if(win&&!win.isDestroyed()&&!win.webContents.isDestroyed())win.webContents.send('workspace',id,{...state,theme:ui.settings.theme})
}
function snapshot(m){
 const {video:v,...info}=m.snapshot
 const {seen,...publicVideo}=v||{}
 return {...info,type:m.type||'muse',displayName:displayName(m),video:{...publicVideo,percent:remaining(v)},interval:interval(m),avatar:memberAvatar(m),avatarKind:hasRealAvatar(m)?m.snapshot.avatarKind:''}
}
function update(m,q,avatar){
 if(closing||m.hidden)return
 if(db.save(m,q,avatar))notify(m.id,{snapshot:snapshot(m)})
 // 登录态等变化只通知管理器,由它按当前策略判定是否补建保活页。
 memberViews.memberStateChanged()
}
const providerRealName=m=>m.snapshot?.nameSource==='provider'&&cleanUserName(m.snapshot.name)
// ChatGPT/Gemini 身份缺失统一判定:真实名字缺失,或真实头像缺失
// (含 Gemini 旧圆环作废);已确认默认头像且 6 小时内查过的不算缺失。
function providerIdentityMissing(m){
  if(!providerRealName(m))return true
  if(hasRealAvatar(m))return false
  if(m.snapshot?.avatarKind==='provider-v2-none'
    &&Date.now()-(m.snapshot.avatarCheckedAt||0)<6*HOUR)return false
  return true
}
const runner=queue(async(id,job)=>{
 const m=members.get(id)
 if(!m||m.hidden||closing)return
 if(m.type&&m.type!=='muse'){
   const needIdentity=providerIdentityMissing(m)||m.snapshot.state==='需登录'
     ||Date.now()-(m.snapshot.nameAt||0)>=6*HOUR
   const data=await readProvider(m.partition,m.type,test?pathToFileURL(path.join(__dirname,'provider-test-'+m.type+'.html')).href:null,{needIdentity}).catch(()=>({state:'刷新失败'}))
   if(closing||m.hidden)return
   const now=Date.now(),old=m.snapshot
   const {name,email,avatar,avatarNone,...fields}=data
   const changed=!!(old.email&&email&&old.email.toLowerCase()!==email.toLowerCase())
   const q={...(changed?{}:old),...fields}
   if(changed){delete q.name;delete q.nameSource;delete q.avatarKind}
   const cleanName=cleanUserName(name)
   if(cleanName){q.name=cleanName;q.nameSource='provider';q.nameAt=now}
   if(email)q.email=email
   if(avatar)q.avatarKind=m.type==='gemini'?'provider-v2':'provider-v1'
   // Gemini 确认默认头像:不存图,清掉旧图(含作废圆环),记检查时间。
   if(avatarNone&&m.type==='gemini'){q.avatarKind='provider-v2-none';q.avatarCheckedAt=now}
   // 已登出:清掉旧账号用户名/邮箱/头像,回到编号名+网站图标占位。
   if(fields.state==='需登录'){delete q.name;delete q.nameSource;delete q.email;delete q.avatarKind}
   if(data.at){
     q.checked=now;q.failures=0
     for(const k of ['fiveHour','week'])if(data[k]!=null)q[k+'At']=data.at
     if(data.fiveHour==null&&old.fiveHour!=null){q.fiveHour=old.fiveHour;q.fiveReset=old.fiveReset;q.fiveResetAt=old.fiveResetAt;q.fiveHourAt=old.fiveHourAt||old.at}
     if(data.week==null&&old.week!=null){q.week=old.week;q.reset=old.reset;q.weekResetAt=old.weekResetAt;q.weekAt=old.weekAt||old.at}
   }else if(job.quota){q.checked=now;q.failures=(old.failures||0)+1}
   update(m,q,fields.state==='需登录'||avatarNone?null:avatar||(!changed&&hasRealAvatar(m)?m.avatar:null))
   // 身份变化同步到已打开的浏览器窗口(标签圆形头像/主页/标题)。
   for(const entry of browserWindows.values()){sendTabs(entry);sendActive(entry)}
   return
 }
 const before=m.snapshot
 const needName=!!job.manual||!museNameOf(before)||before.state==='需登录'||Date.now()-before.nameAt>=6*HOUR||(!before.email&&Date.now()-(before.emailAt||0)>=6*HOUR)
 let data={}
 const wc=memberViews.get(id)?.webContents
 if(!job.quota&&wc&&isMuse(wc)){
   data=await portrait(wc,false,true).catch(()=>({}))
 }
 // 最快直读:页面 Muse 名字一拿到就立即落盘推送,不等额度/头像流程。
 if(data.name&&validMuseName(data.name)&&museNameOf(m.snapshot)!==data.name){
   const q0={...m.snapshot,name:data.name,nameSource:'muse',nameAt:Date.now()}
   update(m,q0,m.avatar)
 }
 if(job.quota||!data.avatar||needName)
   data=await read(m.partition,test?pathToFileURL(path.join(__dirname,'settings-test.html')).href:null,{...job,needName})
 if(closing||m.hidden)return
 const {name,email,avatar,...fields}=data
 const old=m.snapshot,now=Date.now()
 const changed=!!(old.email&&email&&old.email.toLowerCase()!==email.toLowerCase())
 const previous=changed?{}:old
 const q={...previous,...fields}
 if(name&&validMuseName(name)){q.name=name;q.nameSource='muse';q.nameAt=now}
  else if(q.nameSource!=='muse'){delete q.name;delete q.nameSource}
 if(email)q.email=email
 // 已登出:清掉旧账号名称/邮箱/头像,不拿旧资料冒充当前账号。
 if(fields.state==='需登录'){delete q.name;delete q.nameSource;delete q.email;delete q.avatarKind}
 if(needName&&job.quota)q.emailAt=now
 if(job.quota){
   q.checked=now
   q.failures=data.at?0:(previous.failures||0)+1
   if(data.at){
     for(const k of ['week','bonus'])if(data[k]!=null)q[k+'At']=data.at
     if(data.week==null&&previous.week!=null){q.week=previous.week;q.reset=previous.reset;q.weekAt=previous.weekAt||previous.at}
     if(data.bonus==null&&previous.bonus!=null){q.bonus=previous.bonus;q.balance=previous.balance;q.bonusReset=previous.bonusReset;q.bonusAt=previous.bonusAt||previous.at}
   }
 }
 if(job.identity){
   q.avatarChecked=now
   q.avatarFailures=avatar?0:(previous.avatarFailures||0)+1
 }
 if(job.identity)q.portraitVersion=2
 if(avatar)q.avatarKind='muse-blob-v2'
 update(m,q,fields.state==='需登录'?null:avatar||(!changed?m.avatar:null))
},notify)
function request(m,reason){
 if(!m||m.hidden||closing)return
 const job=due(m,Date.now(),reason)
 if((!m.type||m.type==='muse')&&m.snapshot.portraitVersion!==2&&!runner.ids().includes(m.id))job.identity=true
 // Muse 名字缺失/旧账号名残留:启动即强制重读,不等手动刷新或小时周期。
 if((!m.type||m.type==='muse')&&!museNameOf(m.snapshot)&&m.snapshot.state!=='需登录'&&!runner.ids().includes(m.id)){job.identity=true;job.manual=true}
 // ChatGPT/Gemini 真实用户名/头像缺失:启动/定时即补读,不等额度到期。
 if(m.type&&m.type!=='muse'&&m.snapshot.state!=='需登录'&&providerIdentityMissing(m)&&!runner.ids().includes(m.id))job.identity=true
 runner.push(m.id,{...job,login:reason==='login'})
}
function schedule(){
 for(const m of members.values())request(m,'timer')
}
function attach(m,wc){
 let ready=false
 const id=m.id
 sources.set(wc.id,{m,login:()=>{
   if(ready)return
   ready=true
   if(!test&&(!m.snapshot.at||m.snapshot.state==='需登录'||((!m.type||m.type==='muse')&&!m.avatar))&&!runner.ids().includes(m.id))request(m,'login')
 }})
 wc.on('did-start-navigation',e=>{if(e.isMainFrame&&!e.isSameDocument)ready=false})
 if(m.type&&m.type!=='muse'){
  // 登录后回到站点主页:自动读取真实用户名/头像(缺失或曾需登录时,
  // 120 秒节流防导航连发;读到后条件不成立,不再触发)。
  wc.on('did-navigate',(_e,u)=>{
   try{
    if(new URL(u).origin!==new URL(providerOf(m.type).home).origin)return
   }catch{return}
   if(m.snapshot.state!=='需登录'&&!providerIdentityMissing(m))return
   if(Date.now()-(m._identityReqAt||0)<120000)return
   m._identityReqAt=Date.now()
   if(!test&&!runner.ids().includes(m.id))request(m,'login')
   else if(!test)setTimeout(()=>{if(!runner.ids().includes(m.id))request(m,'login')},15000)
  })
 }
 wc.once('destroyed',()=>sources.delete(wc.id))
}
ipcMain.on('muse-signal',(e,type,value)=>{
 if(closing||e.senderFrame!==e.sender.mainFrame||(!test&&!isMuse(e.sender)))return
 const source=sources.get(e.sender.id)
 if(!source||source.m.hidden)return
 const {m}=source,q=m.snapshot,now=Date.now()
 try{
   if(type==='ready')source.login()
   if(['activity','complete','result'].includes(type)){
     db.activity(m,now)
     if(!test)request(m,type==='activity'?'timer':'complete')
   }
   if(type==='complete'||type==='message')incoming(m,type)
   if(type==='warning'&&typeof value==='string'&&exhausted(value)&&!q.video?.start)
     update(m,{...q,video:video(q.video,'auto',now)})
   if(type==='result'){
     const v=result(q.video,{id:value.id,seconds:value.seconds,source:'generated',state:'completed',live:true,time:now},now)
     if(v!==q.video)update(m,{...q,video:v})
   }
 }catch{notify(m.id,{error:'观测未保存'})}
})
function zoom(wc,delta,entry){
 // 悬浮模式页面缩放由基准宽 1024 锁定(Ctrl+/−/0 不生效),避免悬浮 zoom
 // 写进前台记忆;恢复正常窗口后缩放快捷键照常。要看大先恢复窗口。
 if(entry&&entry.mode==='float')return Math.round(wc.getZoomFactor()*100)
 const factor=delta===0?1:Math.min(3,Math.max(.5,Math.round((wc.getZoomFactor()+delta)*10)/10))
 wc.setZoomFactor(factor)
 // 用户在前台调的缩放就是该标签的前台偏好:写入 frontZoom 单一事实源,
 // 之后进出悬浮/导航重申都以它为准,不被 origin 记忆覆盖。
 if(entry)for(const t of entry.tabs)if(t.view.webContents===wc)t.frontZoom=factor
 return Math.round(factor*100)
}
const zoomKeys={Equal:.1,NumpadAdd:.1,Minus:-.1,NumpadSubtract:-.1,Digit0:0,Numpad0:0}
function shortcut(e,k){
 if(k.type!=='keyDown')return
 const code=k.code,active=memberViews.activeView,activeId=memberViews.activeId
 if(k.control&&active&&code==='KeyF'){e.preventDefault();win.webContents.focus();notify(activeId,{find:true})}
 else if(k.control&&active&&Object.hasOwn(zoomKeys,code)){e.preventDefault();notify('',{zoom:zoom(active.webContents,zoomKeys[code])})}
 else if(k.control&&code==='KeyJ'){e.preventDefault();notify('',{focus:'downloads'})}
 else if(k.control&&code==='KeyW'&&activeId&&!members.get(activeId)?.main){e.preventDefault();notify(activeId,{closeTab:true})}
 else if(k.control&&k.shift&&code==='KeyT'){e.preventDefault();notify('',{focus:'reopen'})}
 else if(k.control&&code==='KeyT'&&activeId){e.preventDefault();openBrowser(members.get(activeId))}
 else if(k.control&&k.shift&&code==='KeyA'){e.preventDefault();notify('',{focus:'center'})}
 else if(k.control&&code==='Tab'){e.preventDefault();notify('',{focus:k.shift?'prev':'next'})}
 else if(code==='F5'||k.control&&code==='KeyR'){e.preventDefault();notify('',{focus:'reload'})}
}
async function frameFetchImage(frame,srcURL){
 const code='(async()=>{const src='+JSON.stringify(srcURL)+';'
  +'const buf2b64=b=>{let s="";const u=new Uint8Array(b);for(let i=0;i<u.length;i+=32768)s+=String.fromCharCode.apply(null,u.subarray(i,i+32768));return btoa(s)};'
  +'try{const r=await fetch(src,{credentials:"include"});if(!r.ok)throw Error("HTTP "+r.status);'
  +'return{type:r.headers.get("content-type")||"",b64:buf2b64(await r.arrayBuffer())}}catch(e1){'
  +'const im=[...document.images].find(i=>i.src===src||i.currentSrc===src);'
  +'if(im&&im.naturalWidth){try{const c=document.createElement("canvas");c.width=im.naturalWidth;c.height=im.naturalHeight;'
  +'c.getContext("2d").drawImage(im,0,0);const d=c.toDataURL("image/png");'
  +'return{type:"image/png",b64:d.slice(d.indexOf(",")+1)}}catch(e2){return{err:String(e1&&e1.message||e1)+" / canvas "+String(e2&&e2.message||e2)}}}'
  +'return{err:String(e1&&e1.message||e1)}}})()'
 const r=await frame.executeJavaScript(code)
 if(!r||r.err||!r.b64)throw Error(r&&r.err||'empty result')
 const m=(r.type||'').match(/image\/([\w.+-]+)/)
 return {buf:Buffer.from(r.b64,'base64'),ext:m?m[1]:'png'}
}
async function pageFetchImage(wc,srcURL){
 let frames=[]
 try{frames=wc.mainFrame.framesInSubtree}catch{}
 if(!frames.length)frames=[wc.mainFrame]
 // 图片所属 frame 优先：先探哪个 frame 里有这张 img
 const owners=[]
 for(const f of frames){
  let has=false
  try{has=await f.executeJavaScript('[...document.images].some(i=>i.src==='+JSON.stringify(srcURL)+'||i.currentSrc==='+JSON.stringify(srcURL)+')')}catch{}
  if(has)owners.push(f)
 }
 const errs=[]
 for(const f of owners){
  try{return await frameFetchImage(f,srcURL)}catch(e){errs.push(String(e&&e.message||e))}
 }
 throw Error(errs[0]||'Failed to fetch')
}
async function captureImageFallback(wc,srcURL){
 // 兜底：主 frame 内定位 img 区域截图裁剪（屏幕分辨率 PNG）
 const rect=await wc.executeJavaScript('(()=>{const im=[...document.images].find(i=>i.src==='+JSON.stringify(srcURL)+'||i.currentSrc==='+JSON.stringify(srcURL)+');if(!im)return null;const r=im.getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height,dpr:window.devicePixelRatio||1}})()')
 if(!rect||rect.width<1||rect.height<1)throw Error('capture: img not located')
 const img=await wc.capturePage({x:Math.max(0,Math.floor(rect.x)),y:Math.max(0,Math.floor(rect.y)),width:Math.ceil(rect.width),height:Math.ceil(rect.height)})
 if(img.isEmpty())throw Error('capture: empty')
 return {buf:img.toPNG(),ext:'png'}
}
async function fetchImageBytes(wc,srcURL){
 if(!/^(https?:|blob:|data:image\/)/i.test(srcURL))throw Error()
 if(srcURL.startsWith('data:')){
  const comma=srcURL.indexOf(','),head=srcURL.slice(0,comma),data=srcURL.slice(comma+1)
  const m=head.match(/^data:image\/([\w.+-]+)/)
  return {buf:/;base64$/i.test(head)?Buffer.from(data,'base64'):Buffer.from(decodeURIComponent(data),'utf8'),ext:m?m[1]:'png'}
 }
 if(srcURL.startsWith('blob:')){try{return await pageFetchImage(wc,srcURL)}catch(e){try{return await captureImageFallback(wc,srcURL)}catch{throw e}}}
 let lastErr
 try{
  const res=await wc.session.fetch(srcURL,{headers:{Accept:'image/avif,image/webp,image/png,image/jpeg,image/*,*/*;q=0.8'}})
  if(!res.ok)throw Error('HTTP '+res.status)
  const m=(res.headers.get('content-type')||'').match(/image\/([\w.+-]+)/)
  return {buf:Buffer.from(await res.arrayBuffer()),ext:m?m[1]:'png'}
 }catch(e){lastErr=e}
 try{return await pageFetchImage(wc,srcURL)}
 catch(e){try{return await captureImageFallback(wc,srcURL)}catch{throw Error('会话取图 '+(lastErr&&lastErr.message||lastErr)+'；页面内取图 '+(e&&e.message||e))}}
}
async function saveImage(wc,srcURL){
 try{
  let {buf,ext}=await fetchImageBytes(wc,srcURL)
  ext=(ext==='jpeg'?'jpg':ext.split('+')[0].replace(/[^\w]/g,''))||'png'
  let name='图片.'+ext
  try{
   const base=decodeURIComponent(new URL(srcURL).pathname.split('/').pop()||'')
   if(/\.(png|jpe?g|gif|webp|bmp|svg|avif)$/i.test(base))name=base
  }catch{}
  const dir=downloads.config.folder
  const r=await dialog.showSaveDialog(...(win&&!win.isDestroyed()?[win]:[]),{title:'图片另存为',defaultPath:path.join(dir,name),
   filters:[{name:'图片',extensions:[ext]},{name:'所有文件',extensions:['*']}]})
  if(r.canceled||!r.filePath)return
  fs.writeFileSync(r.filePath,buf)
 }catch(e){
  dialog.showErrorBox('图片另存为','保存失败，请检查图片是否可访问及目标目录权限。')
 }
}
function contextMenu(wc,p,member=null){
 if(!wc||wc.isDestroyed())return
 const f=p.editFlags||{},items=[]
 const sep=()=>{if(items.length&&items[items.length-1].type!=='separator')items.push({type:'separator'})}
 if(member&&/^https?:\/\//i.test(p.linkURL||'')){
   items.push({label:'在新标签页打开链接',click:()=>{
     if(!/^https?:\/\//i.test(p.linkURL))return
     const found=findTabByWc(wc)
     // 用户手动打开链接永不进 AI 窗口
     if(found&&found.entry.owner!=='ai')createTab(found.entry,member,p.linkURL)
     else openBrowser(member,p.linkURL)
   }})
   items.push({label:'在独立窗口打开链接',click:()=>{if(/^https?:\/\//i.test(p.linkURL))openBrowser(member,p.linkURL,{newWindow:true})}})
   items.push({label:'下载链接文件',click:()=>{if(!wc.isDestroyed())wc.downloadURL(p.linkURL)}})
   items.push({label:'复制链接地址',click:()=>clipboard.writeText(p.linkURL)})
   sep()
 }
 if(p.mediaType==='image'&&p.srcURL){
   items.push({label:'复制图片',click:()=>wc.copyImageAt(p.x,p.y)})
   if(/^(https?:|blob:|data:image\/)/i.test(p.srcURL))items.push({label:'下载图片',click:()=>{if(!wc.isDestroyed())wc.downloadURL(p.srcURL)}})
   items.push({label:'图片另存为…',click:()=>saveImage(wc,p.srcURL)})
   items.push({label:'复制图片地址',click:()=>clipboard.writeText(p.srcURL)})
   sep()
 }
 if(p.isEditable){
   items.push({label:'撤销',accelerator:'CmdOrCtrl+Z',enabled:!!f.canUndo,click:()=>wc.undo()})
   items.push({label:'重做',accelerator:'CmdOrCtrl+Y',enabled:!!f.canRedo,click:()=>wc.redo()})
   sep()
   items.push({label:'剪切',accelerator:'CmdOrCtrl+X',enabled:!!f.canCut,click:()=>wc.cut()})
   items.push({label:'复制',accelerator:'CmdOrCtrl+C',enabled:!!f.canCopy,click:()=>wc.copy()})
   items.push({label:'粘贴',accelerator:'CmdOrCtrl+V',enabled:!!f.canPaste,click:()=>wc.paste()})
   items.push({label:'删除',enabled:!!f.canDelete,click:()=>wc.delete()})
   sep()
   items.push({label:'全选',accelerator:'CmdOrCtrl+A',enabled:!!f.canSelectAll,click:()=>wc.selectAll()})
 }else if(member){
   if(p.selectionText)items.push({label:'复制',accelerator:'CmdOrCtrl+C',click:()=>wc.copy()})
   sep()
   const nav=wc.navigationHistory
   const canBack=nav?nav.canGoBack():wc.canGoBack()
   const canFwd=nav?nav.canGoForward():wc.canGoForward()
   items.push({label:'后退',accelerator:'Alt+Left',enabled:canBack,click:()=>nav?nav.goBack():wc.goBack()})
   items.push({label:'前进',accelerator:'Alt+Right',enabled:canFwd,click:()=>nav?nav.goForward():wc.goForward()})
   items.push({label:'刷新',accelerator:'CmdOrCtrl+R',click:()=>wc.reload()})
   sep()
   items.push({label:'全选',accelerator:'CmdOrCtrl+A',click:()=>wc.selectAll()})
 }
 while(items.length&&items[items.length-1].type==='separator')items.pop()
 if(items.length){
  const host=findTabByWc(wc)?.entry||[...browserWindows.values()].find(b=>b.win.webContents===wc)
  popup(host?hostWin(host):win,wc,items) // 悬浮时父窗是悬浮窗,不是隐藏外壳
 }
}
function attachContextMenu(wc,member=null){wc.on('context-menu',(_e,p)=>contextMenu(wc,p,member))}
// ===== 成员页:事实与工厂,放置决策全在 member-views.cjs =====
// 成员后台节流(通用设置,默认开启):开启时后台成员页 detach 并允许
// Chromium 节流,省资源、消息可能延迟;关闭时全部已登录成员页错峰
// 预建、保持挂载且 visible 叠在顶层之下保活,连接不断、实时接收,
// 内存与耗电增加。开关切换经管理器防抖(退出设置页或 5 秒后应用,
// 切回原值取消),浏览器标签节流随已应用策略同步。
function memberLoggedIn(m){
 const q=(m&&m.snapshot)||{}
 return !!m&&!m.hidden&&q.state!=='需登录'&&(q.state==='已登录'||!!q.email||ui.opened.includes(m.id))
}
function memberBounds(){
 if(!win||win.isDestroyed())return {x:0,y:42,width:0,height:0}
 const [width,height]=win.getContentSize()
 return {x:0,y:42,width,height:Math.max(0,height-42)}
}
// 关闭成员标签:界面状态(ui.opened/未读计数)在这里,视图销毁与
// 保活抑制在管理器。
function closeView(id){
 if(!closing){ui.opened=ui.opened.filter(x=>x!==id);saveUi(true)}
 titleCounts.delete(id)
 memberViews.close(id,{userClosed:!closing})
}
// 页面工厂:只构造并接线,注册/挂载/层级/节流由管理器统一决定。
function createMemberView(m,{login=false,throttling=true}={}){
 const id=m.id
 const v=new WebContentsView({webPreferences:{...prefs(m.partition),backgroundThrottling:throttling,preload:path.join(__dirname,'observe.cjs')}})
 const wc=v.webContents
 attach(m,wc)
 restrict(wc,()=>notify(id,{error:'已拦截外部跳转'}),false,true,u=>openBrowser(m,u),providerOf(m.type).origins)
 wc.on('before-input-event',shortcut)
 wc.on('found-in-page',(_e,result)=>{if(id===memberViews.activeId)notify(id,{found:{current:result.activeMatchOrdinal,count:result.matches}})})
 attachContextMenu(wc,m)
 wc.on('page-title-updated',(_e,title)=>{
   const hit=String(title).match(/\((\d+)\)/)
   if(hit&&Number(hit[1])>0){
     const count=Math.min(99,Number(hit[1]))
     if(count>(titleCounts.get(id)||0))incoming(m,'message',count)
     else if(id!==memberViews.activeId)notify(id,{unread:count})
     titleCounts.set(id,count)
   }
   else if(titleCounts.delete(id))notify(id,{unread:0})
 })
 wc.on('did-fail-load',(_e,c,_msg,_url,top)=>{if(top&&c!==-3)notify(id,{error:'加载失败 · 请刷新'})})
 wc.on('render-process-gone',()=>notify(id,{error:'页面已停止 · 请刷新'}))
 const remember=(_e,u)=>{const x=providerUrl(m,u);if(x&&ui.urls[id]!==x){ui.urls[id]=x;saveUi()}}
 wc.on('did-navigate',remember)
 wc.on('did-navigate-in-page',remember)
 wc.loadURL(test?(login?loginFixture:'data:text/html,<p>Offline workspace '+m.code+'</p>'):(providerUrl(m,ui.urls[id])||providerOf(m.type).home)).catch(()=>{})
 return v
}
// 选中成员:意图交给管理器(建页/置顶/聚焦),这里只同步界面状态。
function select(m,login=false){
 const id=m.id
 memberViews.select(m,{login})
 alerts.dismiss(id)
 ui.activeId=id;ui.mode=false
 if(!ui.opened.includes(id))ui.opened.push(id)
 saveUi(true)
 notify(id,{unread:0})
}
function model(){
 const list=[...members.values()]
 const opened=ui.opened.filter(id=>{const m=members.get(id);return m&&!m.hidden})
 return {members:list.map(m=>({id:m.id,code:m.code,main:m.main,hidden:m.hidden,type:m.type||'muse',displayName:displayName(m)})),
 snapshots:Object.fromEntries(list.filter(m=>!m.hidden).map(m=>[m.id,snapshot(m)])),loading:runner.ids(),
 ui:{opened,cardSize:ui.cardSize,theme:ui.settings.theme,activeId:opened.includes(ui.activeId)?ui.activeId:null,mode:!!ui.mode}}
}
async function handle(d){
 if(d.op==='version')return {version:app.getVersion()}
 if(d.op==='updateState')return updateState()
 if(d.op==='updateCheck'){const s=await checkForUpdate();markUpdateSeen();return updateState()}
 if(d.op==='updateSeen')return markUpdateSeen()
 if(d.op==='updateInstall')return installUpdate()
 if(d.op==='updateCancel')return cancelUpdate()
 if(d.op==='accounts')return model()
 if(d.op==='generalSettings')return generalState()
 if(d.op==='generalSetting'){
   ui.settings=setGeneral(ui.settings,d.key,d.value)
   saveUi(true)
   if(d.key==='theme')applyTheme()
   if(d.key==='autoLaunch')applyAutoLaunch(ui.settings.autoLaunch)
   if(d.key==='silentStart')applySilentStart()
   if(d.key==='memberThrottle')memberViews.desiredChanged() // 只登记待应用,退出设置/5秒后生效
   if(d.key==='appIcon'){
     if(ui.settings.appIcon==='custom'&&!fs.existsSync(customIconFile))
       return {...generalState(),ok:false,message:'尚未上传自定义图标'}
     const r=applyAppIcon()
     return {...generalState(),...r}
   }
   return generalState()
 }
 // 文件白名单:全局一份,对所有成员生效。
 if(d.op==='whitelist')return ui.fileWhitelist||[]
 if(d.op==='whitelistRemove'){
   ui.fileWhitelist=cleanWhitelist((ui.fileWhitelist||[]).filter(x=>x!==d.dir))
   saveUi(true);return ui.fileWhitelist
 }
 if(d.op==='whitelistChoose'){
   const r=await dialog.showOpenDialog(win,{title:'选择允许访问的文件夹',properties:['openDirectory']})
   if(r.canceled||!r.filePaths[0])return ui.fileWhitelist||[]
   ui.fileWhitelist=cleanWhitelist([...(ui.fileWhitelist||[]),r.filePaths[0]])
   saveUi(true);return ui.fileWhitelist
 }
 if(d.op==='appIconCustom'){
   const dataUrl=String(d.dataUrl||'')
   if(!/^data:image\//.test(dataUrl)||dataUrl.length>12*1024*1024)
     return {ok:false,message:'图片过大或格式不支持，请换一张'}
   let img=nativeImage.createFromDataURL(dataUrl)
   if(img.isEmpty())return {ok:false,message:'图片读取失败，请换一张'}
   const {width,height}=img.getSize()
   img=img.crop(centerCropRect(width,height)).resize({width:512,height:512})
   img=nativeImage.createFromBitmap(roundedAlpha(img.toBitmap(),512,512),
     {width:512,height:512})
   fs.mkdirSync(iconDir,{recursive:true})
   fs.writeFileSync(customIconFile,img.toPNG())
   ui.settings=setGeneral(ui.settings,'appIcon','custom');saveUi(true)
   const r=applyAppIcon()
   return {...generalState(),...r}
 }
 if(d.op==='permissions')return getPermissions()
 if(d.op.startsWith('relay')){
   try{
     if(d.op==='relayState')return {ok:true,...relay.state()}
     if(d.op==='relaySave')return {ok:true,...await relay.save(d)}
     if(d.op==='relayClear')return {ok:true,...relay.clear()}
     if(d.op==='relayTest')return await relay.test(d)
     // 复制安装口令:主进程向中继申请一次性配对码,拼好(含中继地址与
    // 配对码,不含长期凭据/服务器令牌)直接写剪贴板,口令不进入渲染
    // 进程;不区分账户、不选成员,成员名单只作身份目录随口令带上,
    // 供 Muse 认领自己的成员编号。中继过旧时报错,不回退旧口令。
    if(d.op==='relayCopyInstallCommand'){
      clipboard.writeText(await relay.installCommand())
      return {ok:true}
    }
    // 复制安装包:生成带新鲜配对码的 zip,把文件本身复制到剪贴板
    // (CF_HDROP),用户粘贴到 Muse 对话框即附件发送。
    if(d.op==='relayCopyInstallPackage'){
      const zipPath=await relay.createInstallPackage()
      await copyFileToClipboard(zipPath)
      return {ok:true,path:zipPath}
    }
    if(d.op==='relayOpenInstallFolder'){
      const zipPath=relay.lastInstallPackage||await relay.createInstallPackage()
      shell.showItemInFolder(zipPath)
      return {ok:true,path:zipPath}
    }
  }catch(e){return {ok:false,message:String(e.message||e)}}
 }
 if(d.op==='downloadPanel'){
   const a=d.anchor&&typeof d.anchor==='object'?d.anchor:null
   const anchor=a?{right:+a.right,bottom:+a.bottom}:null
   return showMainDownloadPanel(d.id,anchor)
 }
 if(downloadOps.has(d.op))return downloads.command(d,win)
 if(d.op==='permission'){
   const state=setPermission(d.key,d.value)
   if(!state.notifications)alerts.clear()
   return state
 }
 if(d.op==='privacySettings'){
   const pages={privacy:'ms-settings:privacy',microphone:'ms-settings:privacy-microphone',camera:'ms-settings:privacy-webcam',location:'ms-settings:privacy-location'}
   if(!Object.hasOwn(pages,d.page))throw Error()
   await shell.openExternal(pages[d.page]);return true
 }
 if(d.op==='add'){
   const m=db.add(validType(d.type))
   members.set(m.id,m)
   return m.id
 }
 if(d.op==='ui'){
   const opened=Array.isArray(d.opened)?[...new Set(d.opened)].filter(id=>{const m=members.get(id);return m&&!m.hidden}):[]
   ui.opened=opened
   if(opened.includes(d.activeId))ui.activeId=d.activeId
   ui.mode=!!d.mode
   if(['small','medium','large'].includes(d.cardSize))ui.cardSize=d.cardSize
   for(const id of Object.keys(ui.urls))if(!members.has(id))delete ui.urls[id]
   saveUi(true)
   return true
 }
 if(d.op==='findPage'){
   const wc=memberViews.activeView?.webContents
   if(!wc||wc.isDestroyed()||d.id!==memberViews.activeId)return false
   if(!d.text)wc.stopFindInPage('clearSelection')
   else wc.findInPage(String(d.text).slice(0,256),{forward:d.forward!==false,findNext:!!d.next})
   if(d.close)wc.focus()
   return true
 }
 if(d.op==='center'){memberViews.showShell();ui.mode=true;saveUi(true);return true}
 // 退出设置页(任意路径,渲染层统一观测 settingsPage 隐藏):应用待生效的节流切换
 if(d.op==='settingsExited'){memberViews.applyPending();return true}
 if(d.op==='reload'){const v=memberViews.activeView;if(v&&!v.webContents.isDestroyed())v.webContents.reload();return true}
 if(d.op==='refresh'){
   for(const m of members.values())if(!d.id||d.id===m.id)request(m,'manual')
   return true
 }
 if(d.op==='memberMenu'||d.op==='browser'){
   const mm=members.get(d.id)
   if(!mm||mm.hidden)throw Error()
   if(d.op==='browser'){openBrowser(mm);return true}
   popup(win,win.webContents,[
     {label:'打开账号页',click:()=>activateMember(mm.id)},
     {label:'刷新额度',click:()=>request(mm,'manual')},
     {type:'separator'},
     {label:'以成员身份新建网页',click:()=>openBrowser(mm)}
   ])
   return true
 }
 const m=members.get(d.id)
 if(!m||m.hidden)throw Error() // 已移除账号不提供恢复
 switch(d.op){
   case 'signin':{
     if(signing)throw Error()
     const c=credentials(d.login,d.password)
     delete d.password
     delete d.login
     select(m,true)
     const view=memberViews.activeView
     if(test&&view.webContents.getURL()!==loginFixture)await view.webContents.loadURL(loginFixture)
     signing=true
     signIn(view.webContents,c,()=>memberViews.activeView===view&&!closing,loginFixture)
       .then(status=>notify(m.id,{login:status})).finally(()=>{signing=false})
     return true
   }
   case 'select': select(m);break
   case 'close':{
     if(m.main)throw Error()
     closeView(m.id)
     // Added but closed before login finished: drop the empty account
     // instead of leaving a blank card in the collaboration center.
     if(db.removeEmpty(m)){members.delete(m.id);ui.opened=ui.opened.filter(x=>x!==m.id);delete ui.urls[m.id];saveUi(true);return {removed:true}}
     break
   }
   case 'archive':
     db.hide(m,true);runner.drop(m.id);alerts.dismiss(m.id);closeView(m.id)
     for(const b of [...browserWindows.values()])
       for(const t of [...b.tabs])if(t.member===m)closeTab(b,t.id)
     break
  case 'sitePasswords':return vault.siteList(m.id)
  case 'sitePasswordDelete':vault.siteRemove(m.id,String(d.origin),d.login?String(d.login):undefined);return vault.siteList(m.id)
  case 'sitePasswordReveal':{
    const c=vault.siteGet(m.id,String(d.origin),d.login?String(d.login):undefined);if(!c)throw Error()
    return {origin:d.origin,login:c.login,password:c.password}
  }
   case 'video':update(m,{...m.snapshot,video:video(m.snapshot.video,d.action,d.at)});break
   default:throw Error()
 }
 return true
}

// ===== 内部浏览器:多标签窗口,每标签绑定成员身份(session partition 隔离) =====
// 新建默认同窗新标签;不同身份可同窗共存,标签以 Muse 名字+颜色标识防串号。
const browserWindows=new Map() // shell webContents id -> entry
// 窗口呈现统一走 window-policy:用户意图与 Agent 意图分离。
// 不再有"误激活归还焦点"逻辑——它会把 AI 窗口打到其他应用底层且与用户点击打架;
// 焦点隔离靠 Agent 不主动激活 + CDP 输入通道实现。
const browserUrl=pathToFileURL(path.join(__dirname,'browser.html')).href
const panelUrl=pathToFileURL(path.join(__dirname,'panel.html')).href
const browserStore=new BrowserStore(home)
const MEMBER_COLORS=['#0568dd'] // 强调色统一 Muse 蓝,与协作中心一致
const faviconCache=new Map() // origin -> data URL(仅内存,面板/标签共用)
const closedTabs=[] // {memberId,url,title} Ctrl+Shift+T 恢复
function resolveInput(text){
 const t=String(text||'').trim()
 if(!t)return null
 if(/^https?:\/\//i.test(t)){
   try{const u=new URL(t);return u.username||u.password?null:u.href}catch{return null}
 }
 if(/^[a-z][a-z\d+.\-]*:/i.test(t)&&!/^localhost:\d+/i.test(t)&&!/^[-.\w]+\.\w+:\d+/.test(t))return null
 if(/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/\S*)?$/i.test(t))return 'http://'+t
 if(/^\d{1,3}(\.\d{1,3}){3}(:\d+)?(\/\S*)?$/.test(t))return 'http://'+t
 if(!/\s/.test(t)&&/^[^\s]+\.[a-z]{2,}(:\d+)?([/?#]\S*)?$/i.test(t))return 'https://'+t
 return 'https://www.baidu.com/s?wd='+encodeURIComponent(t)
}
// 单一数据源:Muse 名字只在这里算一次(reader 从 muse-name/头像卡片读,
// 刷新时与头像一起同步;账号名/邮箱前缀/handle 永不作显示名)。
// 卡片/标签页/设置/悬浮/菜单/通知/自动化全部消费 displayName,不再各算各的。
function validMuseName(name){
 return typeof name==='string'&&!!name.trim()&&name.length<=64&&!name.includes('@')
  &&!/^[a-z0-9]{8,}$/.test(name)&&!/^\d+$/.test(name)
}
function museNameOf(s){return s&&s.nameSource==='muse'&&validMuseName(s.name)?s.name:''}
function displayName(m){
 if(m&&m.type&&m.type!=='muse'){
  // 真实用户名优先;未登录/未读到才用编号占位名(ChatGPT01/Gemini01)。
  const real=providerRealName(m)
  return real||providerName(m.type,[...members.values()],m.id)
 }
 const s=m?.snapshot||{}
 const muse=museNameOf(s)
 if(muse)return muse
 // 默认占位按成员顺序编号 Muse01/02...,取到真实 Muse 名字后自动替换。
 const list=[...members.values()].filter(x=>!x.hidden)
 const idx=m&&m.id?list.findIndex(x=>x.id===m.id):-1
 return 'Muse'+String((idx>=0?idx:0)+1).padStart(2,'0')
}
function memberColor(m){return MEMBER_COLORS[0]}
// AI 会话未接管 = 锁定:挡用户鼠标(锁定层)+窗口不可聚焦(焦点隔离),合成 sendInputEvent 直达页面不受影响
const aiLocked=entry=>!!(entry&&entry.session&&!entry.paused)
// 全局窗口尺寸记忆(非账户):钳制到可见工作区,多屏/分辨率变化不飞出屏幕。
function clampBrowserBounds(b={}){
 const displays=screen.getAllDisplays()
 let area=screen.getPrimaryDisplay().workArea,best=-1
 const bx=Number.isFinite(b.x)?b.x:area.x,by=Number.isFinite(b.y)?b.y:area.y
 for(const d of displays){
   const a=d.workArea
   const ix=Math.max(0,Math.min(bx+(b.width||1180),a.x+a.width)-Math.max(bx,a.x))
   const iy=Math.max(0,Math.min(by+(b.height||820),a.y+a.height)-Math.max(by,a.y))
   if(ix*iy>best){best=ix*iy;area=a}
 }
 const width=Math.max(640,Math.min(Math.round(b.width)||1180,area.width))
 const height=Math.max(480,Math.min(Math.round(b.height)||820,area.height))
 const clamp=(v,start,end)=>Math.max(start,Math.min(v,end))
 const x=Number.isFinite(b.x)?clamp(Math.round(b.x),area.x,area.x+area.width-width):area.x+Math.round((area.width-width)/2)
 const y=Number.isFinite(b.y)?clamp(Math.round(b.y),area.y,area.y+area.height-height):area.y+Math.round((area.height-height)/2)
 return {x,y,width,height}
}
function saveBrowserBounds(entry){
 const bw=entry.win
 if(entry.owner==='ai')return // Agent 窗口尺寸不污染用户开窗记忆
 if(!bw||bw.isDestroyed()||bw.isMinimized()||entry.mode&&entry.mode!=='front')return
 try{
   // 最大化时 getNormalBounds 仍是还原尺寸,不会把尺寸记坏。
   ui.browser={...bw.getNormalBounds(),maximized:bw.isMaximized()}
   saveUi()
 }catch{}
}
const activeTabOf=entry=>entry.tabs.find(t=>t.id===entry.activeTabId)||entry.tabs[0]||null
function sendTo(entry,state){
 if(entry&&!entry.win.isDestroyed()&&!entry.win.webContents.isDestroyed())
   entry.win.webContents.send('browser-state',{...state,theme:ui.settings.theme})
}
function sendTabs(entry,force=false){
 const payload={activeTabId:entry.activeTabId,tabs:entry.tabs.map(t=>({
   id:t.id,title:t.title||'新建网页',url:t.hasPage&&!t.view.webContents.isDestroyed()?t.view.webContents.getURL():'',
   member:displayName(t.member),avatar:memberAvatar(t.member),color:memberColor(t.member),
   favicon:t.favicon||'',loading:!!t.loading,muted:!!t.muteState?.muted}))}
 const sig=JSON.stringify(payload)
 if(sig===entry._tabsSig)return
 const structural=force||!entry._tabsSig||entry._tabsCount!==payload.tabs.length||entry._tabsActive!==payload.activeTabId
 entry._tabsSig=sig;entry._tabsCount=payload.tabs.length;entry._tabsActive=payload.activeTabId
 entry._tabsPayload=payload
 if(structural){clearTimeout(entry._tabsTimer);entry._tabsTimer=null;sendTo(entry,payload);return}
 if(!entry._tabsTimer)entry._tabsTimer=setTimeout(()=>{entry._tabsTimer=null;sendTo(entry,entry._tabsPayload)},90)
}
function sendActive(entry){
 const tab=activeTabOf(entry)
 if(!tab)return
 const wc=tab.view.webContents
 if(wc.isDestroyed())return
 const nav=wc.navigationHistory
 const url=tab.hasPage&&wc.getURL()!=='about:blank'?wc.getURL():''
 const payload={url,hasPage:tab.hasPage,error:!!tab.error,loading:!!tab.loading,
   zoom:Math.round(wc.getZoomFactor()*100),member:displayName(tab.member),
   avatar:memberAvatar(tab.member),
   favorite:url?browserStore.isFavorite(tab.member.id,url):false,
   favorites:browserStore.favorites(tab.member.id),
   canBack:nav?nav.canGoBack():false,canForward:nav?nav.canGoForward():false}
 const sig=JSON.stringify(payload)
 if(sig!==entry._activeSig){entry._activeSig=sig;sendTo(entry,payload)}
 if(!entry.win.isDestroyed())
   entry.win.setTitle((entry.owner==='ai'?'AI · ':'')+(tab.hasPage?(tab.title||'网页'):'新建网页')+' · '+displayName(tab.member))
}
function fitBrowser(entry){
 if(!entry||!entry.win||entry.win.isDestroyed())return false
 if(entry.floatWin&&!entry.floatWin.isDestroyed()){
   // 最小化中/尺寸未定型时不写 bounds:此时 contentSize 是假尺寸,
   // 写下去视图被压成 0 或错位,任务栏恢复后只剩透明框(拖拽才恢复)。
   if(entry.floatWin.isMinimized())return false
   const [w,h]=entry.floatWin.getContentSize()
   if(!winPolicy.decideRelayout({mode:'float',width:w,height:h}).apply)return false
   const inset=entry.session?4:0
   const webBounds={x:inset,y:inset,width:Math.max(0,w-inset*2),height:Math.max(0,h-inset*2)}
   for(const t of entry.tabs){
     if(t.view.webContents.isDestroyed())continue
     const active=t.id===entry.activeTabId
     t.view.setVisible(active&&t.hasPage&&!t.error)
     try{t.view.setBorderRadius(10)}catch{}t.view.setBounds(webBounds) // 全部标签保持布局,用户切走时 AI 继续操作
   }
   fitAiViews(entry,webBounds,w,h)
   // 会话内缩(0<->4px)引起的宽度小变化同步定型 zoom,避免 locate 后
   // 120ms 节流窗口内视口漂移点偏;拖拽大变化仍节流跟随防抖动。
   if(entry._floatWebW!=null&&Math.abs(webBounds.width-entry._floatWebW)<=16)applyFloatZoom(entry)
   else scheduleFloatZoom(entry)
   entry._floatWebW=webBounds.width
   return true
 }
 if(entry.win.isMinimized())return false
 const [w,h]=entry.win.getContentSize()
 if(!winPolicy.decideRelayout({mode:'front',width:w,height:h}).apply)return false
 const top=entry.chromeH||88
 // 胶囊悬浮叠网页底部不占布局:网页视图底部恢复 6px,不再内缩 64px(免裁切+底部白条)
 const inset=entry.session?4:6
 const webBounds={x:inset,y:top,width:Math.max(0,w-inset*2),height:Math.max(0,h-top-6)}
 for(const t of entry.tabs){
   if(t.view.webContents.isDestroyed())continue
   const active=t.id===entry.activeTabId
   t.view.setVisible(active&&t.hasPage&&!t.error)
   try{t.view.setBorderRadius(10)}catch{}try{t.view.setBackgroundColor(nativeTheme.shouldUseDarkColors?'#2b2b2b':'#ffffff')}catch{}
   t.view.setBounds(webBounds)
 }
 fitAiViews(entry,webBounds,w,h)
 return true
}
// 统一 relayout 入口:restore/show/present/模式切换都走这里,与 resize
// 路径做同一件事(重申 bounds+可见性+zoom),幂等。restore 事件到达时
// 窗口尺寸可能未定型,短重试(0/60/180ms,代次守卫)等定型后补齐,
// 不靠用户拖拽调大小才恢复内容。最小化中直接放弃,等 restore 再来。
function relayout(entry,reason=''){
 if(!entry||entry.win.isDestroyed())return false
 const host=(entry.floatWin&&!entry.floatWin.isDestroyed())?entry.floatWin:entry.win
 if(host.isMinimized())return false
 const gen=(entry._relayoutGen=(entry._relayoutGen||0)+1)
 const attempt=()=>{
   if(entry._relayoutGen!==gen||entry.win.isDestroyed())return
   const h=(entry.floatWin&&!entry.floatWin.isDestroyed())?entry.floatWin:entry.win
   if(h.isMinimized())return
   const [w,hh]=h.getContentSize()
   const d=winPolicy.decideRelayout({mode:entry.mode,width:w,height:hh})
   if(!d.apply)return
   fitBrowser(entry)
   applyEntryZoom(entry) // bounds 定型后按当前模式重申 zoom 单一事实源
   raiseAiViews(entry);pushAiViews(entry)
 }
 attempt()
 for(const ms of [0,60,180])setTimeout(attempt,ms)
 return true
}
function navigateTab(tab,u,focus=true){
 const entry=tab.entry,wc=tab.view.webContents
 if(!u||!/^https?:\/\//i.test(u)){sendTo(entry,{invalid:true});return false}
 tab.hasPage=true;tab.error=false;tab.target=u
 if(tab.id===entry.activeTabId){fitBrowser(entry);sendActive(entry)}
 wc.loadURL(u).catch(()=>{})
 const host=hostWin(entry)
 if(focus&&!aiLocked(entry)&&tab.id===entry.activeTabId&&host&&!host.isDestroyed()&&!host.isMinimized()&&host.isVisible()&&host.isFocused())wc.focus()
 return true
}
function activateTab(entry,tabId,focus=true){
 const tab=entry.tabs.find(t=>t.id===tabId)
 if(!tab)return false
 if(panel&&panel.owner===entry&&panel.memberId!==tab.member.id)hidePanel()
 entry.activeTabId=tabId
 applyEntryZoom(entry) // 切标签按当前模式重申 zoom(防 origin 记忆串扰),不跳布局
 fitBrowser(entry);sendTabs(entry);sendActive(entry)
 const host=hostWin(entry)
 if(focus&&host&&!host.isDestroyed()&&!host.isMinimized()&&host.isVisible()&&host.isFocused()){
   if(aiLocked(entry)){
     // 用户手动切标签:焦点留外壳层键盘不进网页;层级由用户点击自然决定,不主动置顶
     if(entry.mode!=='float')entry.win.webContents.focus()
   }else if(tab.hasPage&&!tab.error)tab.view.webContents.focus()
   else if(entry.mode!=='float')entry.win.webContents.focus()
 }
 return true
}
function closeTab(entry,tabId){
 const i=entry.tabs.findIndex(t=>t.id===tabId)
 if(i<0)return false
 const [tab]=entry.tabs.splice(i,1)
 const url=tab&&tab.hasPage?tab.view.webContents.getURL():''
 if(/^https?:\/\//i.test(url)){
   closedTabs.push({memberId:tab.member.id,url,title:tab.title})
   if(closedTabs.length>20)closedTabs.shift()
 }
 try{entry.win.contentView.removeChildView(tab.view)}catch{}
 try{entry.floatWin?.contentView.removeChildView(tab.view)}catch{}
 // 不在关闭的标签上写 zoom:那会改掉同 origin 其余标签共享的 origin
 // zoom 记忆,把仍在悬浮的标签缩放打乱。关后对剩余标签按模式重申。
 try{if(!tab.view.webContents.isDestroyed())tab.view.webContents.close()}catch{}
 applyEntryZoom(entry)
 if(!entry.tabs.length){if(!entry.win.isDestroyed())entry.win.close();return true}
 if(entry.activeTabId===tabId){
   const next=entry.tabs[Math.max(0,i-1)]
   entry.activeTabId=next.id
   activateTab(entry,next.id,hostWin(entry)?.isFocused?.())
 }else{fitBrowser(entry);sendTabs(entry)}
 return true
}
function detachTab(entry,tabId){
 if(entry.tabs.length<2)return false
 // 悬浮中分离:原 entry 保持悬浮,不把隐藏外壳拉到桌面
 const i=entry.tabs.findIndex(t=>t.id===tabId)
 if(i<0)return false
 const [tab]=entry.tabs.splice(i,1)
 try{entry.win.contentView.removeChildView(tab.view)}catch{}
 try{entry.floatWin?.contentView.removeChildView(tab.view)}catch{}
 const target=createBrowserWindow({owner:entry.owner})
 tab.muteState=winPolicy.inheritMuteState(tab.muteState) // 分离窗口继承该标签当前静音决定,不重置默认
 // 分离到新前台窗口:frontZoom 保留为该标签前台偏好,稍后 fitBrowser 后
 // 由 applyEntryZoom(target) 按前台模式重申(未进悬浮且无记忆时回 100%)
 tab.entry=target
 target.tabs.push(tab)
 target.win.contentView.addChildView(tab.view)
 if(entry.activeTabId===tabId&&entry.tabs.length){
   entry.activeTabId=entry.tabs[Math.max(0,i-1)].id
 }
 fitBrowser(entry);sendTabs(entry);sendActive(entry)
 target.activeTabId=tab.id
 fitBrowser(target);applyEntryZoom(target);sendTabs(target);sendActive(target);applyMute(target)
 presentWindow(target,{who:'user'})
 if(tab.hasPage&&!aiLocked(target))tab.view.webContents.focus()
 return true
}
async function loadFavicon(tab,urls){
 const wc=tab.view.webContents
 for(const u of urls||[]){
   try{
     let data=''
     if(/^data:image\//i.test(u)&&u.length<90000)data=u
     else if(/^https?:\/\//i.test(u)){
       const res=await wc.session.fetch(u)
       if(!res.ok)continue
       const buf=Buffer.from(await res.arrayBuffer())
       if(!buf.length||buf.length>65536)continue
       const type=(res.headers.get('content-type')||'image/png').split(';')[0]
       if(!/^image\//.test(type))continue
       data='data:'+type+';base64,'+buf.toString('base64')
     }
     if(!data)continue
     tab.favicon=data
     try{faviconCache.set(new URL(wc.getURL()).origin,data)}catch{}
     sendTabs(tab.entry)
     return
   }catch{}
 }
}
function browserKeys(getTab){
 return (e,k)=>{
  if(k.type!=='keyDown')return
  const tab=getTab()
  if(!tab)return
  const entry=tab.entry
  if(!entry||entry.win.isDestroyed())return
  const wc=tab.view.webContents,code=k.code
  const done=fn=>{e.preventDefault();fn()}
  // 锁定期间用户键盘只许切标签(合成输入 operating>0 放行)
  const tabSwitchKey=k.control&&(code==='Tab'||code==='KeyT'||/^Digit[1-9]$/.test(code))
  if(aiLocked(entry)&&entry.operating===0&&!tabSwitchKey){e.preventDefault();return}
  if(k.control&&k.shift&&code==='KeyT')done(()=>{
    const last=[...closedTabs].reverse().find(x=>members.get(x.memberId)&&!members.get(x.memberId).hidden)
    if(last){closedTabs.splice(closedTabs.indexOf(last),1)
      if(entry.owner==='ai'&&entry.operating===0)openBrowser(members.get(last.memberId),last.url)
      else createTab(entry,members.get(last.memberId),last.url)}
  })
  else if(k.control&&code==='KeyT')done(()=>{
    // 用户在 AI 窗口 Ctrl+T -> 独立用户窗口,不在 AI 窗口建标签
    if(entry.owner==='ai'&&entry.operating===0)openBrowser(tab.member)
    else createTab(entry,tab.member)
  })
  else if(k.control&&code==='KeyW')done(()=>closeTab(entry,tab.id))
  else if(k.control&&code==='Tab')done(()=>{
    const i=entry.tabs.findIndex(t=>t.id===entry.activeTabId)
    const n=entry.tabs.length
    if(n>1)activateTab(entry,entry.tabs[(i+(k.shift?-1:1)+n)%n].id)
  })
  else if(k.control&&/^Digit[1-9]$/.test(code))done(()=>{
    const n=Number(code.slice(5))
    const t=n===9?entry.tabs.at(-1):entry.tabs[n-1]
    if(t)activateTab(entry,t.id)
  })
  else if(k.control&&Object.hasOwn(zoomKeys,code))done(()=>{sendTo(entry,{zoom:zoom(wc,zoomKeys[code],entry)})})
  else if(k.control&&code==='KeyJ')done(()=>showPanel(entry,'downloads'))
  else if(k.control&&code==='KeyH')done(()=>showPanel(entry,'history'))
  else if(k.control&&k.shift&&code==='KeyO')done(()=>showPanel(entry,'favorites'))
  else if(k.control&&code==='KeyD')done(()=>toggleFavorite(entry))
  else if(k.control&&code==='KeyF')done(()=>{if(!aiLocked(entry))entry.win.webContents.focus();sendTo(entry,{focusFind:true})})
  else if(k.control&&code==='KeyL')done(()=>{if(!aiLocked(entry))entry.win.webContents.focus();sendTo(entry,{focusAddress:true})})
  else if(code==='F5'||k.control&&code==='KeyR')done(()=>{if(tab.error)navigateTab(tab,tab.target);else wc.reload()})
  else if(k.alt&&code==='ArrowLeft')done(()=>{wc.navigationHistory?.canGoBack()&&wc.navigationHistory.goBack()})
  else if(k.alt&&code==='ArrowRight')done(()=>{wc.navigationHistory?.canGoForward()&&wc.navigationHistory.goForward()})
 }
}
function createTab(entry,m,url,opts={}){
 const view=new WebContentsView({webPreferences:{...prefs(m.partition),backgroundThrottling:memberViews.appliedThrottle,preload:path.join(__dirname,'observe.cjs')}})
 const tab={id:randomUUID(),entry,member:m,view,hasPage:!!url,error:false,target:url||'',title:'新建网页',favicon:'',loading:false,
  muteState:winPolicy.initialMuteState({origin:opts.origin||'user',mode:entry.mode})}
 entry.tabs.push(tab)
 ;(entry.floatWin&&!entry.floatWin.isDestroyed()?entry.floatWin:entry.win).contentView.addChildView(view)
 raiseAiViews(entry)
 const wc=view.webContents
 wc.setWindowOpenHandler(({url:u,disposition})=>{
   if(/^(blob:|data:)/i.test(u||'')){try{wc.downloadURL(u)}catch{};return {action:'deny'}}
   if(/^https?:\/\//i.test(u||'')){
     if(tab.entry.owner==='ai'&&tab.entry.tabs.length>=30)return {action:'deny'} // AI 标签上限,弹窗不堆积
     // 页面脚本弹窗/后台标签不抢焦点,避免乱跳;用户点 target=_blank 才激活
     const now=Date.now()
     if(tab._lastPopupUrl===u&&now-(tab._lastPopupAt||0)<2000)return {action:'deny'}
     tab._lastPopupUrl=u;tab._lastPopupAt=now
     // 会话锁定期间弹窗强制后台:不激活、不聚焦(foreground-tab 也不例外),免得抢用户焦点/切走 AI 标签
     createTab(tab.entry,tab.member,u,{origin:'popup',activate:disposition==='foreground-tab'&&!aiLocked(tab.entry),focus:!aiLocked(tab.entry)})
   }
   return {action:'deny'}
 })
 for(const type of ['will-navigate','will-redirect'])wc.on(type,e=>{
   if(e.isMainFrame!==false&&!/^https?:\/\//i.test(e.url))e.preventDefault()
 })
 wc.on('did-fail-load',(_e,code,_text,u,top)=>{
   if(!top||code===-3||wc.isDestroyed()||!tab.hasPage)return
   tab.error=true;tab.target=u;tab.loading=false
   fitBrowser(tab.entry);sendTabs(tab.entry)
   if(tab.id===tab.entry.activeTabId)sendActive(tab.entry)
 })
 wc.on('did-start-navigation',e=>{
   if(!e.isMainFrame||e.isSameDocument)return
   tab.error=false;tab.hasPage=e.url!=='about:blank'
   if(e.url!==tab.target)tab.favicon=''
   fitBrowser(tab.entry)
   if(tab.id===tab.entry.activeTabId)sendActive(tab.entry)
 })
 const navigated=(_e,u)=>{
   applyTabZoom(tab.entry,tab) // Chromium 按 origin 记忆 zoom,导航提交后按当前模式重申(悬浮/前台都)
   if(/^https?:\/\//i.test(u))browserStore.record(tab.member.id,u,tab.title!=='新建网页'?tab.title:'')
   sendTabs(tab.entry)
   if(tab.id===tab.entry.activeTabId)sendActive(tab.entry)
   pushPanel()
 }
 wc.on('did-navigate',navigated)
 wc.on('did-navigate-in-page',navigated)
 wc.on('did-finish-load',()=>{applyTabZoom(tab.entry,tab);applyTabFloatCss(tab.entry,tab,true)}) // 加载完成再重申 zoom 与悬浮滚动条隐藏:模式切换与导航竞态的尾巴在此收口
 wc.on('page-title-updated',(_e,title)=>{
   tab.title=title||'网页'
   browserStore.retitle(tab.member.id,wc.getURL(),tab.title)
   sendTabs(tab.entry)
   if(tab.id===tab.entry.activeTabId)sendActive(tab.entry)
 })
 wc.on('page-favicon-updated',(_e,urls)=>loadFavicon(tab,urls))
 wc.on('did-start-loading',()=>{tab.loading=true;sendTabs(tab.entry);if(tab.id===tab.entry.activeTabId)sendTo(tab.entry,{loading:true})})
 wc.on('did-stop-loading',()=>{tab.loading=false;sendTabs(tab.entry);if(tab.id===tab.entry.activeTabId)sendActive(tab.entry)})
 wc.on('found-in-page',(_e,r)=>{if(tab.id===tab.entry.activeTabId)sendTo(tab.entry,{findResult:{active:r.activeMatchOrdinal,matches:r.matches}})})
 attachContextMenu(wc,m)
 wc.on('before-input-event',(e,input)=>{const en=tab.entry;if(en.session&&!en.paused&&en.operating===0&&!(input.control&&input.code==='KeyT')){e.preventDefault();return}browserKeys(()=>tab)(e,input)})
 applyTabMute(tab) // 创建那一刻定静音:Agent/弹窗新标签导航前默认静音,之后归用户决定
 tab.frontZoom=winPolicy.initialFrontZoom(entry.mode) // 悬浮新建前台偏好=100%,不把当前小缩放存为前台记忆
 applyTabZoom(entry,tab) // 导航前按当前模式定 zoom,防 origin 记忆带入错误缩放
 const wantFocus=opts.focus!==false&&!aiLocked(entry)&&!!hostWin(entry)?.isFocused?.()
 if(url)navigateTab(tab,url,wantFocus)
 else wc.loadURL('about:blank').catch(()=>{})
 if(opts.activate===false){fitBrowser(entry);sendTabs(entry,true)}
 else activateTab(entry,tab.id,wantFocus)
 return tab
}

// ===== AI 操作窗口模式:前台 / 纯网页悬浮窗;自动化不抢焦点 =====
// 悬浮=独立无边框小窗只放网页(标题栏/地址栏都在主窗口里,主窗口隐藏);
// 最小化走系统按钮缩到任务栏;特效只一圈:前台在外壳层,悬浮在悬浮窗覆盖层,页面内不注入。
const SESSION_IDLE_MS=45000
// 静音是标签级状态(见 window-policy):Agent/弹窗新建标签默认静音,创建后
// 完全由用户菜单开关决定;Agent 操作/会话/模式切换/复用绝不写静音状态。
const tabMuted=tab=>!!tab?.muteState?.muted
function applyTabMute(tab){
 try{if(tab?.view?.webContents&&!tab.view.webContents.isDestroyed())tab.view.webContents.setAudioMuted(tabMuted(tab))}catch{}
}
function applyMute(entry){for(const t of entry?.tabs||[])applyTabMute(t)} // 只把各标签既有状态落到 webContents,不改状态
// 悬浮缩放:页面按基准宽 1024 排版,zoom=网页内容宽/1024 等比缩小显示。
// 进悬浮保存每标签前台 zoom,切回前台/分离逐标签恢复;悬浮内 Ctrl+/−/0
// 已在 zoom() 禁用,悬浮 zoom 绝不写进前台记忆。悬浮无接管入口,
// 要操作页面先恢复正常窗口(顶部条「恢复窗口」)。
function floatWebWidth(entry){
 const fw=entry?.floatWin
 if(fw&&!fw.isDestroyed()){const [w]=fw.getContentSize();return Math.max(0,w-(entry.session?8:0))}
 const b=entry?.floatBounds
 return b&&b.width?Math.max(0,b.width-(entry.session?8:0)):winPolicy.FLOAT_DEFAULT_WIDTH
}
function applyTabZoom(entry,tab){
 // zoom 单一事实源:目标只由当前模式+frontZoom 决定,任何路径幂等重申。
 if(!entry||!tab||tab.view.webContents.isDestroyed())return
 const wc=tab.view.webContents
 const st=winPolicy.zoomTarget({frontZoom:tab.frontZoom},entry.mode,floatWebWidth(entry),wc.getZoomFactor())
 tab.frontZoom=st.frontZoom
 if(Math.abs(wc.getZoomFactor()-st.zoom)>0.001)try{wc.setZoomFactor(st.zoom)}catch{}
}
function applyEntryZoom(entry){
 if(!entry)return
 for(const t of entry.tabs)applyTabZoom(entry,t)
}
function applyFloatZoom(entry){
 if(!entry||entry.mode!=='float')return
 applyEntryZoom(entry)
}
// 悬浮窗隐藏页面滚动条:小窗里用户无法操作滚动条,只占画面。仅悬浮模式
// 注入 CSS 隐藏(滚动本身不受影响,滚轮/Agent scroll 照常),切回前台移除,
// 正常窗口滚动条保持原样。导航后 insertCSS 可能失效,加载完成时重申。
const FLOAT_HIDE_SCROLLBAR_CSS='::-webkit-scrollbar{width:0!important;height:0!important;display:none!important}'
 +'html{scrollbar-width:none!important}'
async function applyTabFloatCss(entry,tab,force){
 if(!entry||!tab||tab.view.webContents.isDestroyed())return
 const wc=tab.view.webContents
 try{
  if(entry.mode==='float'){
   if(force&&tab._floatCssKey){try{await wc.removeInsertedCSS(tab._floatCssKey)}catch{}tab._floatCssKey=null}
   if(!tab._floatCssKey)tab._floatCssKey=await wc.insertCSS(FLOAT_HIDE_SCROLLBAR_CSS)
  }else if(tab._floatCssKey){
   const key=tab._floatCssKey;tab._floatCssKey=null
   await wc.removeInsertedCSS(key)
  }
 }catch{tab._floatCssKey=null}
}
function applyEntryFloatCss(entry){
 if(!entry)return
 for(const t of entry.tabs)applyTabFloatCss(entry,t)
}
function scheduleFloatZoom(entry){
 // 拖拽缩放/会话内缩变化时节流跟随:停稳 120ms 后再重算,拖拽中不连续重排
 if(!entry||entry.mode!=='float')return
 clearTimeout(entry._floatZoomTimer)
 entry._floatZoomTimer=setTimeout(()=>{entry._floatZoomTimer=null;if(entry.mode==='float')applyFloatZoom(entry)},120) // 切回前台后尾巴不写悬浮 zoom
}
function restoreFrontZoom(entry){
 // 切回前台逐标签恢复 frontZoom 并保留该偏好(不清掉,防下次进悬浮
 // 把被 origin 记忆污染的当前 zoom 重新存为前台记忆导致漂移)。
 if(entry&&entry.mode==='front')applyEntryZoom(entry)
}
// AI 悬浮层分离三件,互不占布局:
//  lockView   透明锁定层,只盖网页区域,挡用户鼠标(AI 合成事件直达页面不受影响)
//  capsuleView 独立透明胶囊,悬浮叠网页底部居中,不裁切、不挤压网页
//  floatTopView 悬浮窗顶部条(拖动+悬停最大化),占顶部 44px
// 边框环:前台在外壳层 #aiFxBorder,悬浮在悬浮窗底图层(网页内缩 4px 露出),始终单圈。
const aiViewBase='<!doctype html><meta charset=utf-8><style>'+
 'html,body{margin:0;height:100%;background:transparent;overflow:hidden;font:14px/1.4 "Segoe UI","Microsoft YaHei UI",sans-serif;user-select:none}'
const lockHtml=aiViewBase+'body{cursor:not-allowed}</style>'
const capsuleHtml=aiViewBase+
 'body{display:flex;align-items:center;justify-content:center}'+
 '#capsule{display:none;align-items:center;gap:10px;padding:9px 10px 9px 16px;border-radius:99px;color:#fff;'+
 'background:rgba(18,24,38,.88);box-shadow:0 10px 34px rgba(0,0,0,.35);white-space:nowrap}'+
 '#dot{width:9px;height:9px;border-radius:50%;background:#4da3ff;box-shadow:0 0 10px #4da3ff;animation:pu 1.2s ease-in-out infinite}'+
 '@keyframes pu{50%{opacity:.35}}'+
 '#capBtn{border:0;border-radius:99px;padding:6px 14px;background:#0568dd;color:#fff;cursor:pointer;font:inherit;font-weight:600}'+
 '#capBtn:hover{background:#0a74e8}'+
 '</style><div id=capsule><span id=dot></span><span id=capText>AI Agent 正在操作</span><button id=capBtn>接管</button></div>'+
 '<script>let st={};'+
 'document.getElementById("capBtn").onclick=()=>browser.overlay({op:st.paused?"returnControl":"takeover"});'+
 'window.__setAi=s=>{st=s;'+
 'document.getElementById("capsule").style.display=s.session?"flex":"none";'+
 'document.getElementById("capText").textContent=s.paused?"AI Agent 已暂停,你来操作":"AI Agent 正在操作";'+
 'document.getElementById("capBtn").textContent=s.paused?"交还":"接管";'+
 'document.getElementById("dot").style.animationPlayState=s.paused?"paused":"running"};</'+'script>'
const floatTopHtml=aiViewBase+
 '#drag{position:fixed;left:0;right:0;top:0;height:44px;-webkit-app-region:drag;opacity:0}'+
 '#maxBtn{position:fixed;top:8px;left:8px;transform:translateY(-4px);height:34px;'+
 'padding:0 16px;border:1.5px solid #0568dd;border-radius:99px;-webkit-app-region:no-drag;'+
 'background:#fff;color:#0568dd;font-size:13.5px;font-weight:600;cursor:pointer;'+
 'display:flex;align-items:center;gap:7px;box-shadow:0 6px 20px rgba(5,104,221,.22);'+
 'opacity:0;pointer-events:none;transition:opacity .16s ease-out,transform .16s ease-out}'+
 'body:hover #maxBtn,body:hover .sideBtn{opacity:1;pointer-events:auto}'+
 'body:hover #maxBtn{transform:translateY(0)}'+
 '.sideBtn{position:fixed;top:8px;height:34px;padding:0 13px;border:1.5px solid #0568dd;border-radius:99px;'+
 '-webkit-app-region:no-drag;background:#fff;color:#0568dd;font-size:13px;font-weight:600;cursor:pointer;'+
 'box-shadow:0 6px 20px rgba(5,104,221,.22);opacity:0;pointer-events:none;transition:opacity .16s ease-out}'+
 '#muteBtn{right:60px;padding:0 10px}#minBtn{right:10px;width:44px;padding:0}'+
 '</style><div id=drag></div>'+
 '<button id=maxBtn title="恢复窗口" aria-label="恢复窗口">'+
 '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M16 8V6.5A2.5 2.5 0 0 0 13.5 4H6.5A2.5 2.5 0 0 0 4 6.5v7A2.5 2.5 0 0 0 6.5 16H8"/></svg>'+
 '<span>恢复窗口</span></button>'+
 '<button id=muteBtn class=sideBtn title="静音/开启当前标签声音">静音</button>'+
 '<button id=minBtn class=sideBtn title="最小化" aria-label="最小化">—</button>'+
 '<script>document.getElementById("maxBtn").onclick=()=>browser.overlay({op:"floatRestore"});'+
 'document.getElementById("minBtn").onclick=()=>browser.overlay({op:"floatMinimize"});'+
 'document.getElementById("muteBtn").onclick=()=>browser.overlay({op:"toggleMute"});'+
 'window.__setAi=s=>{document.getElementById("muteBtn").textContent=s.muted?"开启声音":"静音"};</'+'script>'
const floatRingHtml=aiViewBase+
 '#ring{position:fixed;inset:0;border-radius:12px;padding:3px;pointer-events:none;display:none;'+
 'background:linear-gradient(120deg,#0568dd,#7ab5f5,#9b5de5,#0568dd);background-size:300% 300%;'+
 '-webkit-mask:linear-gradient(#fff 0 0) content-box,linear-gradient(#fff 0 0);-webkit-mask-composite:xor;mask-composite:exclude;'+
 'animation:mv 2.6s linear infinite;filter:drop-shadow(0 0 10px rgba(5,104,221,.75))}'+
 '@keyframes mv{0%{background-position:0% 50%}100%{background-position:300% 50%}}'+
 '</style><div id=ring></div>'+
 '<script>window.__setRing=on=>{document.getElementById("ring").style.display=on?"block":"none"};</'+'script>'
function makeAiView(entry,html){
 const view=new WebContentsView({webPreferences:{...safe,partition:'local-shell',
   preload:path.join(__dirname,'browser-preload.cjs')}})
 try{view.setBackgroundColor('#00000000')}catch{}
 view.webContents.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(html)).catch(()=>{})
 view.webContents.on('did-finish-load',()=>pushAiViews(entry))
 return view
}
function ensureAiViews(entry){
 if(!entry?.lockView||entry.lockView.webContents?.isDestroyed?.()!==false)entry.lockView=makeAiView(entry,lockHtml)
 if(!entry?.capsuleView||entry.capsuleView.webContents?.isDestroyed?.()!==false)entry.capsuleView=makeAiView(entry,capsuleHtml)
 if(!entry?.floatTopView||entry.floatTopView.webContents?.isDestroyed?.()!==false)entry.floatTopView=makeAiView(entry,floatTopHtml)
}
const aiHost=entry=>entry?.floatWin&&!entry.floatWin.isDestroyed?.()?entry.floatWin:entry?.win
function raiseAiViews(entry){
 const host=aiHost(entry)
 // 顺序即层级:锁定层 < 胶囊 < 悬浮顶部条,都在网页之上
 for(const v of [entry.lockView,entry.capsuleView,entry.floatTopView]){
   if(!v||v.webContents?.isDestroyed?.()!==false)continue
   try{entry.win.contentView.removeChildView(v)}catch{}
   try{entry.floatWin?.contentView.removeChildView(v)}catch{}
   try{host.contentView.addChildView(v)}catch{}
 }
}
function fitAiViews(entry,webBounds,w,h){
 if(!entry.session&&entry.mode!=='float'){
   for(const v of [entry.lockView,entry.capsuleView,entry.floatTopView])
     if(v&&v.webContents?.isDestroyed?.()===false)try{v.setVisible(false)}catch{}
   return
 }
 ensureAiViews(entry);raiseAiViews(entry)
 const locked=aiLocked(entry)
 entry.lockView.setVisible(locked)
 if(locked)entry.lockView.setBounds(webBounds)
 const capW=Math.min(460,Math.max(280,w-24)),capH=72
 entry.capsuleView.setVisible(!!entry.session&&entry.mode!=='float') // 悬浮无接管入口,恢复窗口才能接管
 if(entry.session)entry.capsuleView.setBounds({x:Math.round((w-capW)/2),y:Math.max(0,h-capH-4),width:capW,height:capH})
 const floating=entry.mode==='float'
 entry.floatTopView.setVisible(floating)
 if(floating){entry.floatTopView.setBounds({x:0,y:0,width:w,height:44})}
 pushAiViews(entry)
}
function pushAiViews(entry){
 try{
  if(!entry||entry.win?.isDestroyed?.())return
  const st={mode:entry.mode,session:!!entry.session,paused:!!entry.paused,muted:tabMuted(activeTabOf(entry))}
  for(const cv of [entry.capsuleView,entry.floatTopView])
   if(cv?.webContents&&!cv.webContents.isDestroyed())
    cv.webContents.executeJavaScript('window.__setAi&&window.__setAi('+JSON.stringify(st)+')').catch(()=>{})
  const fw=entry.floatWin
  if(fw&&!fw.isDestroyed?.()&&fw.webContents&&!fw.webContents.isDestroyed())
    fw.webContents.executeJavaScript('window.__setRing&&window.__setRing('+JSON.stringify(!!entry.session)+')').catch(()=>{})
 }catch(e){logCrash('pushAiViews',e)}
}
// 窗口层级正常逻辑:始终可聚焦,用户点击自然置顶,点别的窗口自然被覆盖;
// AI 操作/接管/交还/会话起止都不主动 show/focus/moveTop,不自己跳顶层。
// 锁定只挡网页内容区(锁定层+键盘拦截),标签栏与窗口按钮可点。
function applyFocusIsolation(entry){
 // 不再切换 setFocusable:不可聚焦窗口会从任务栏/Alt+Tab 消失,与最小化状态打架,
 // 正是"最小化后图标不见"的根因之一。窗口始终可聚焦;锁定只挡网页内容区,
 // Agent 输入走 CDP 不激活宿主窗口。
 if(aiLocked(entry)&&entry.mode==='front'&&entry.win&&!entry.win.isDestroyed()&&entry.win.isFocused())
   try{entry.win.webContents?.focus()}catch{}
}
const hostWin=entry=>(entry?.floatWin&&!entry.floatWin.isDestroyed())?entry.floatWin:entry?.win
// 统一呈现入口:所有 show/restore/focus/moveTop 都经这里按策略决策。
function presentWindow(entry,intent={}){
 const host=hostWin(entry)
 if(!host||host.isDestroyed())return {action:'none',reason:'destroyed'}
 const decision=winPolicy.decidePresent(
   {minimized:host.isMinimized()||!!entry.userMinimized,visible:host.isVisible()},
   {who:intent.who||'agent',present:intent.present||'background',isNew:!!intent.isNew})
 if(decision.action==='none')return decision
 try{host.setSkipTaskbar(false)}catch{}
 if(decision.action==='inactive'){host.showInactive();relayout(entry,'present-inactive');return decision}
 // foreground:restore -> show -> moveTop -> focus 的正确顺序处理 Windows 前台锁定;
 // 短暂 alwaysOnTop 提升后恢复原层级,不常驻置顶压住其他应用。
 const wasTop=host.isAlwaysOnTop()&&!entry._briefTop
 entry._presenting=true
 if(decision.restore&&host.isMinimized())host.restore() // restore 事件里 pendingMode 因 _presenting 延后
 entry.userMinimized=false
 host.show()
 try{host.moveTop()}catch{}
 if(decision.briefTop&&!wasTop){try{host.setAlwaysOnTop(true)}catch{}
   entry._briefTop=true
   clearTimeout(entry._presentTimer)
   // 无条件恢复层级:用户在 350ms 内最小化也不能让窗口恢复后常驻置顶压人
   entry._presentTimer=setTimeout(()=>{entry._briefTop=false
     try{if(!host.isDestroyed())host.setAlwaysOnTop(false)}catch{}},350)}
 host.focus()
 entry._presenting=false
 relayout(entry,'present') // restore/show 后重申 bounds+可见性+zoom,与 resize 同路
 if(entry.pendingMode){ // 呈现完成后再应用延后模式,新 host 再按原意图呈现,避免双窗同现/焦点落旧 host
   applyPendingMode(entry)
   if(intent.who!=='user'&&intent.present==='foreground')
     return presentWindow(entry,{who:'agent',present:'foreground',isNew:false})
   if(intent.who==='user')return presentWindow(entry,{who:'user'})}
 return decision
}
function aiUi(entry){
 try{
  if(!entry||entry.win?.isDestroyed?.())return
  applyFocusIsolation(entry)
  sendTo(entry,{operating:!!entry.session,paused:entry.paused,windowMode:entry.mode,owner:entry.owner,muted:tabMuted(activeTabOf(entry)),
    locked:aiLocked(entry),maximized:!entry.win.isDestroyed()&&entry.win.isMaximized()})
  pushAiViews(entry);fitBrowser(entry)
 }catch(e){logCrash('aiUi',e)}
}
function startSession(entry){
 clearTimeout(entry.sessionTimer);entry.sessionTimer=null
 if(!entry.session)entry.session=true
 aiUi(entry)
}
function scheduleSessionEnd(entry){
 clearTimeout(entry.sessionTimer);entry.sessionTimer=null
 if(entry.paused||!entry.session)return
 entry.sessionTimer=setTimeout(()=>{
   if(!entry||entry.win?.isDestroyed?.()||entry.operating>0||entry.paused)return
   entry.session=false;aiUi(entry)
 },SESSION_IDLE_MS)
}
function endSession(entry){
 clearTimeout(entry.sessionTimer);entry.sessionTimer=null
 if(entry.paused)return
 entry.session=false;aiUi(entry)
}
function setPaused(entry,paused){
 entry.paused=!!paused
 if(entry.paused){clearTimeout(entry.sessionTimer);entry.sessionTimer=null;entry.session=true}
 aiUi(entry)
 // 接管/交还不主动置顶抢焦点:点胶囊时窗口已由用户点击自然置顶
 if(!entry.paused)scheduleSessionEnd(entry)
 try{fs.appendFileSync(path.join(home,'automation-log.jsonl'),
   JSON.stringify({at:new Date().toISOString(),action:paused?'takeover-pause':'takeover-return'})+'\n')}catch{}
}
function setWindowMode(entry,mode,opts={}){
 if(!entry||entry.win.isDestroyed())return false
 if(mode==='button')mode='float' // 旧折叠按钮模式并入纯网页悬浮
 if(!['front','float'].includes(mode))return false
 const bw=entry.win,manual=!!opts.manual
 const host=hostWin(entry)
 const hostMinimized=!!(entry.userMinimized||(host&&!host.isDestroyed()&&host.isMinimized()))
 // 用户最小化期间 Agent 改模式:延后到用户从任务栏恢复,不拉起/不吞掉最小化状态
 const decision=winPolicy.decideModeChange({minimized:hostMinimized,operating:entry.operating||0},{manual})
 if(decision.defer){entry.pendingMode=mode;return {ok:true,deferred:true,mode}}
 entry.pendingMode=null
 if(mode===entry.mode){
   if(manual)presentWindow(entry,{who:'user'})
   return true
 }
 if(mode==='float'){
   if(entry.floatWin&&!entry.floatWin.isDestroyed())return true
   const wasMinimized=bw.isMinimized()
   if(!wasMinimized)entry.savedBounds=bw.getNormalBounds()
   const area=screen.getDisplayMatching(entry.floatBounds&&Number.isFinite(entry.floatBounds.x)?entry.floatBounds:bw.getBounds()).workArea
   // 窗口外框固定 16:9:旧记忆(520x380 等)保留宽度、高度按 16:9 重算迁移
   const fb=winPolicy.normalizeFloatBounds(entry.floatBounds||{width:winPolicy.FLOAT_DEFAULT_WIDTH},area,ui.settings.floatCorner)
   entry.floatBounds=fb
   const fw2=new BrowserWindow({x:fb.x,y:fb.y,width:fb.width,height:fb.height,...winPolicy.floatWindowOptions(),
     minWidth:winPolicy.FLOAT_MIN_WIDTH,minHeight:winPolicy.FLOAT_MIN_HEIGHT,
     title:'AI 悬浮窗 · '+displayName(activeTabOf(entry)?.member||{}),icon:currentWindowIcon(),autoHideMenuBar:true,
     webPreferences:{...safe,partition:'local-shell'}})
   fw2.removeMenu()
   try{fw2.setAspectRatio(winPolicy.FLOAT_ASPECT)}catch{} // 拖拽宽高始终等比,不单独调宽/高
   // 悬浮窗底图层只画边框环一圈,网页内缩露出;胶囊/锁定/顶部条是独立视图叠在网页上
   fw2.webContents.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(floatRingHtml)).catch(()=>{})
   fw2.webContents.on('did-finish-load',()=>pushAiViews(entry))
   entry.floatWin=fw2;entry.mode='float'
   for(const t of entry.tabs){
     try{bw.contentView.removeChildView(t.view)}catch{}
     try{fw2.contentView.addChildView(t.view)}catch{}
   }
   ensureAiViews(entry);raiseAiViews(entry)
   applyFloatZoom(entry) // 显示前应用:保存前台 zoom,页面按 1024 宽排版缩小
   applyEntryFloatCss(entry) // 悬浮隐藏页面滚动条
   fw2.on('resize',()=>{
     if(fw2.isMinimized())return // 最小化假尺寸不写 bounds/记忆
     fitBrowser(entry) // 内含节流 zoom 跟随
     // 程序化兜底:setAspectRatio 在个别平台/边角拖拽下可能偏离,停稳后归一化
     clearTimeout(entry._floatRatioTimer)
     entry._floatRatioTimer=setTimeout(()=>{
       if(fw2.isDestroyed()||entry.mode!=='float'||fw2.isMinimized())return
       const area2=screen.getDisplayMatching(fw2.getBounds()).workArea
       const nb=winPolicy.normalizeFloatBounds(fw2.getNormalBounds(),area2)
       const cur=fw2.getNormalBounds()
       if(Math.abs(nb.width-cur.width)>1||Math.abs(nb.height-cur.height)>1)fw2.setBounds(nb)
       entry.floatBounds=nb;applyFloatZoom(entry)
     },160)
   })
   fw2.on('move',()=>{if(fw2.isMinimized())return // 最小化位置(-32000)不污染悬浮位置记忆
     entry.floatBounds=winPolicy.normalizeFloatBounds(fw2.getNormalBounds(),
     screen.getDisplayMatching(fw2.getBounds()).workArea)})
   fw2.on('minimize',()=>{entry.userMinimized=true;try{fw2.setSkipTaskbar(false)}catch{}}) // 悬浮窗本就置顶,不动层级
   fw2.on('restore',()=>{entry.userMinimized=false
     // 任务栏/Alt+Tab 恢复:先应用延后模式(可能切回前台),再对当前模式
     // 统一 relayout 重申 bounds+可见性+zoom。旧路径只重申 aspect/zoom
     // 不重申视图 bounds/可见性,尺寸未定型时视图停在 0/隐藏,只剩透明框,
     // 拖拽 resize 才恢复——relayout 与 resize 同路且带定型短重试。
     try{fw2.setAspectRatio(winPolicy.FLOAT_ASPECT)}catch{}
     applyPendingMode(entry,{manual:!entry._presenting})
     if(entry.mode==='float'&&!fw2.isDestroyed()){
       const cur=fw2.getNormalBounds()
       if(cur.width>=winPolicy.FLOAT_MIN_WIDTH&&cur.height>=winPolicy.FLOAT_MIN_HEIGHT){
         const nb=winPolicy.normalizeFloatBounds(cur,
           screen.getDisplayMatching(fw2.getBounds()).workArea)
         if(Math.abs(nb.width-cur.width)>1||Math.abs(nb.height-cur.height)>1)fw2.setBounds(nb)
         entry.floatBounds=nb}}
     relayout(entry,'float-restore')})
   fw2.on('show',()=>{if(!fw2.isMinimized()){entry.userMinimized=false;relayout(entry,'float-show')}})
   fw2.on('close',e=>{if(!entry._closingFloat){e.preventDefault();setWindowMode(entry,'front',{manual:true})}})
   // 主窗口隐藏由悬浮窗接管任务栏图标(同 AppUserModelID 分组,图标不消失);
   // Agent 切换且最小化已在上层延后;手动切换时 hide 外壳避免双图标。
   if(!wasMinimized||manual)bw.hide()
   if(wasMinimized&&manual)entry.userMinimized=false
   if(manual)presentWindow(entry,{who:'user'})
   else if(!wasMinimized){fw2.showInactive();relayout(entry,'enter-float')}
 }else{
   const fw2=entry.floatWin
   const floatMinimized=!!(fw2&&!fw2.isDestroyed()&&fw2.isMinimized())
   entry.mode='front';entry.floatWin=null
   clearTimeout(entry._floatZoomTimer);clearTimeout(entry._floatRatioTimer)
   if(fw2&&!fw2.isDestroyed()){
     entry.floatBounds=winPolicy.normalizeFloatBounds(fw2.getNormalBounds(),
       screen.getDisplayMatching(fw2.getBounds()).workArea)
     for(const t of entry.tabs){
       try{fw2.contentView.removeChildView(t.view)}catch{}
       try{bw.contentView.addChildView(t.view)}catch{}
     }
     for(const v of [entry.lockView,entry.capsuleView,entry.floatTopView])
       if(v)try{fw2.contentView.removeChildView(v)}catch{}
     entry._closingFloat=true;fw2.close();entry._closingFloat=false
   }
   bw.setAlwaysOnTop(false);bw.setSkipTaskbar(false);bw.setMinimumSize(640,480)
   try{bw.setAspectRatio(0)}catch{} // 前台窗口解除 16:9 锁定
   restoreFrontZoom(entry) // 逐标签恢复进悬浮前的前台 zoom
   applyEntryFloatCss(entry) // 切回前台恢复页面滚动条
   if(manual)presentWindow(entry,{who:'user'})
   else if(floatMinimized||entry.userMinimized){
     // 用户最小化的是悬浮窗:回到前台模式后仍保持最小化,任务栏图标保留
     if(!bw.isVisible())bw.showInactive()
     bw.minimize();entry.userMinimized=true
   }
   else if(!bw.isMinimized()&&!bw.isVisible())bw.showInactive()
   if(!bw.isMinimized())relayout(entry,'exit-float') // 前台 bounds+zoom 定型重申,防导航竞态尾巴
 }
 applyMute(entry) // 只把既有静音状态重新落到 webContents,不改用户决定
 aiUi(entry);sendActive(entry) // 同步地址栏 zoom 胶囊,不显示过期悬浮缩放
 return true
}
function applyPendingMode(entry,opts={}){
 if(!entry?.pendingMode||entry.win?.isDestroyed?.()||entry._presenting)return
 // 仍不满足应用条件(最小化/操作中且非手动)时保留 pending 直接返回,
 // 否则 presentWindow->applyPending->setWindowMode(defer)->present 会递归。
 const host=hostWin(entry)
 const minimized=!!(entry.userMinimized||(host&&!host.isDestroyed()&&host.isMinimized()))
 if(entry.operating>0||(!opts.manual&&minimized))return // 操作中延后不被 restore 的 manual 绕过
 const mode=entry.pendingMode;entry.pendingMode=null
 setWindowMode(entry,mode,opts)
}
ipcMain.on('ai-takeover',(e,kind)=>{
 const found=findTabByWc(e.sender)
 if(!found)return
 if(kind==='takeover')setPaused(found.entry,true)
 else if(kind==='return')setPaused(found.entry,false)
})
function createBrowserWindow(opts={}){
 const saved=ui.browser||{}
 let bounds=clampBrowserBounds(opts.owner==='ai'
   ?{...saved,width:Math.min(saved.width||1180,1280),height:Math.min(saved.height||820,860)}:saved)
 if(browserWindows.size){
   const off=28*Math.min(browserWindows.size,6)
   bounds=clampBrowserBounds({...bounds,x:bounds.x+off,y:bounds.y+off})
 }
 // 不用原生 titleBarOverlay:它不透明盖住外壳 AI 边框右上角;窗口按钮自绘在外壳层
 const bw=new BrowserWindow({...bounds,...winPolicy.browserWindowOptions(opts.owner),minWidth:640,minHeight:480,title:'新建网页',
   titleBarStyle:'hidden',
   icon:currentWindowIcon(),autoHideMenuBar:true,
   webPreferences:{...safe,partition:'local-shell',preload:path.join(__dirname,'browser-preload.cjs'),additionalArguments:['--app-theme='+ui.settings.theme]}})
 bw.removeMenu()
 const entry={win:bw,owner:opts.owner==='ai'?'ai':'user',tabs:[],activeTabId:null,findOpen:false,chromeH:88,mode:'front',paused:false,operating:0,session:false,sessionTimer:null,floatWin:null,lockView:null,capsuleView:null,floatTopView:null,savedBounds:null,floatBounds:null,userMinimized:false,pendingMode:null,_presentTimer:null}
 entry.send=state=>sendTo(entry,state)
 entry.fit=()=>fitBrowser(entry)
 entry.activateTab=(tabId,focus=false)=>activateTab(entry,tabId,focus)
 entry.closeTab=tabId=>closeTab(entry,tabId)
 entry.navigateTab=(tab,u,focus)=>navigateTab(tab,u,focus)
 entry.setMode=(mode,opts)=>setWindowMode(entry,mode,opts)
 entry.isMuted=tab=>tabMuted(tab||activeTabOf(entry)) // 当前标签实际静音状态
 entry.hostState=()=>{const h=hostWin(entry);return {minimized:!!(h&&!h.isDestroyed()&&h.isMinimized()),
   visible:!!(h&&!h.isDestroyed()&&h.isVisible()),mode:entry.mode}}
 const shellId=bw.webContents.id
 browserWindows.set(shellId,entry)
 attachContextMenu(bw.webContents)
 bw.webContents.setWindowOpenHandler(()=>({action:'deny'}))
 bw.webContents.on('will-navigate',e=>e.preventDefault())
 bw.webContents.on('before-input-event',(e,k)=>{
   if(aiLocked(entry)&&entry.operating===0&&k.type==='keyDown'&&
     !(k.control&&(k.code==='Tab'||k.code==='KeyT'||/^Digit[1-9]$/.test(k.code)))){e.preventDefault();return}
   browserKeys(()=>activeTabOf(entry))(e,k)
 })
 bw.on('resize',()=>{fitBrowser(entry);saveBrowserBounds(entry)})
 bw.on('move',()=>saveBrowserBounds(entry))
 bw.on('maximize',()=>{saveBrowserBounds(entry);sendTo(entry,{maximized:true});fitBrowser(entry)})
 bw.on('unmaximize',()=>{fitBrowser(entry);saveBrowserBounds(entry);sendTo(entry,{maximized:false})})
 bw.on('minimize',()=>{
   entry.userMinimized=true
   if(entry._briefTop){entry._briefTop=false;clearTimeout(entry._presentTimer)
     try{bw.setAlwaysOnTop(false)}catch{}}
   try{bw.setSkipTaskbar(false)}catch{} // 最小化后任务栏图标必须保留
 })
 bw.on('restore',()=>{entry.userMinimized=false;applyPendingMode(entry,{manual:!entry._presenting});relayout(entry,'front-restore')})
 bw.on('show',()=>{if(!bw.isMinimized()){entry.userMinimized=false;relayout(entry,'front-show')}})
 bw.on('close',()=>{saveBrowserBounds(entry);saveUi(true);if(panel&&panel.owner===entry)hidePanel();if(entry.floatWin&&!entry.floatWin.isDestroyed()){entry._closingFloat=true;entry.floatWin.close()}})
 bw.on('closed',()=>{
   clearTimeout(entry.sessionTimer);entry.sessionTimer=null;entry.session=false;entry.operating=0
   browserWindows.delete(shellId)
   for(const v of [entry.lockView,entry.capsuleView,entry.floatTopView])
     try{if(v&&!v.webContents.isDestroyed())v.webContents.close()}catch{}
   for(const t of entry.tabs)try{if(!t.view.webContents.isDestroyed())t.view.webContents.close()}catch{}
   entry.tabs=[]
 })
 bw.loadURL(browserUrl).catch(()=>{})
 if(saved.maximized&&opts.owner!=='ai')bw.maximize() // Agent 新窗不全屏覆盖用户
 warmupPanel(bw)
 return entry
}
function openBrowser(m,url,opts={}){
 if(closing||!m||m.hidden)return null
 const auto=!!opts.automation
 let entry=null,isNew=false,reused=false
 if(!opts.newWindow){
   const list=[...browserWindows.values()].filter(b=>!b.win.isDestroyed())
   // 统一窗口:窗口只按所有权分用户/AI 两类,永不按成员分窗——不同
   // 成员的新标签都进同一个内建浏览器窗口,身份靠标签圆形头像区分;
   // 登录态仍按成员分区隔离。用户/AI 分开是焦点与锁定隔离,不是成员隔离。
   entry=list.filter(b=>auto?b.owner==='ai':b.owner!=='ai').at(-1)||null
 }
 if(!entry){entry=createBrowserWindow(auto?{owner:'ai'}:{});isNew=true}
 const activate=opts.activate!==false
 let tab=null
 const reuseTab=auto&&opts.reuse?entry.tabs.find(t=>t.id!==entry.activeTabId&&t.member===m):null
 if(reuseTab){
   // 复用最旧的非活动标签,不堆积新标签;无非活动标签时新建,绝不导航走活动标签
   tab=reuseTab;reused=true
   if(url&&/^https?:\/\//i.test(url))navigateTab(tab,url,false)
   if(activate)activateTab(entry,tab.id,false)
 }else{
   // 新建标签那一刻定默认:Agent 新建默认静音,用户新建默认有声;复用已有标签不改音量
   tab=createTab(entry,m,url&&/^https?:\/\//i.test(url)?url:undefined,
     {origin:auto?'agent':'user',focus:!auto&&!aiLocked(entry)&&activate,activate})
 }
 if(opts.mode)setWindowMode(entry,opts.mode,{manual:!auto})
 // 呈现策略:用户打开 -> 前台;Agent 默认后台(新窗口 showInactive、已有窗口不动、
 // 用户最小化保持);Agent 显式 present:'foreground' 才可靠拉到前台。
 if(!auto)presentWindow(entry,{who:'user'})
 else if(opts.present==='foreground')presentWindow(entry,{who:'agent',present:'foreground',isNew})
 else presentWindow(entry,{who:'agent',present:isNew?'inactive':'background',isNew})
 return {entry,tab,isNew,reused}
}
function userNewTab(entry,member,url){
 // 用户手动新建:在 AI 窗口触发时开独立用户窗口,不污染 AI 标签集合
 if(entry&&entry.owner==='ai')return openBrowser(member,url)
 return createTab(entry,member,url)
}
const findTabByWc=wc=>{
 for(const entry of browserWindows.values()){
   const tab=entry.tabs.find(t=>t.view.webContents===wc)
   if(tab)return {entry,tab}
 }
 return null
}
function toggleFavorite(entry){
 const tab=activeTabOf(entry)
 if(!tab||!tab.hasPage)return false
 const url=tab.view.webContents.getURL()
 const fav=browserStore.toggleFavorite(tab.member.id,url,tab.title)
 sendActive(entry);pushPanel()
 return fav
}
function tabMenu(entry,tabId){
 const tab=entry.tabs.find(t=>t.id===tabId)
 if(!tab)return
 const url=tab&&tab.hasPage?tab.view.webContents.getURL():'' // 主窗口面板 owner=null 无 tab
 popup(entry.win,entry.win.webContents,[
   {label:'分离为独立窗口',enabled:entry.tabs.length>1,click:()=>detachTab(entry,tabId)},
   {label:'复制链接',enabled:/^https?:\/\//i.test(url),click:()=>clipboard.writeText(url)},
   {label:'重新加载',enabled:tab.hasPage,click:()=>tab.view.webContents.reload()},
   {type:'separator'},
   {label:'新建标签页',accelerator:'CmdOrCtrl+T',click:()=>userNewTab(entry,tab.member)},
   {label:tabMuted(tab)?'开启声音（当前标签）':'网页静音（当前标签）',
     click:()=>{tab.muteState=winPolicy.userToggleMuteState(tab.muteState);applyTabMute(tab);sendTabs(entry,true);aiUi(entry);pushAiViews(entry)}},
   {type:'separator'},
   {label:'关闭标签页',accelerator:'CmdOrCtrl+W',click:()=>closeTab(entry,tabId)},
   {label:'关闭其他标签页',enabled:entry.tabs.length>1,click:()=>{
     for(const t of [...entry.tabs])if(t.id!==tabId)closeTab(entry,t.id)
     activateTab(entry,tabId)
   }},
   {label:'关闭右侧标签页',enabled:entry.tabs.findIndex(t=>t.id===tabId)<entry.tabs.length-1,click:()=>{
     const i=entry.tabs.findIndex(t=>t.id===tabId)
     for(const t of entry.tabs.slice(i+1))closeTab(entry,t.id)
   }}
 ])
}
async function clearBrowsingData(entry){
 const tab=activeTabOf(entry)
 if(!tab)return
 const m=tab.member
 const {response}=await dialog.showMessageBox(hostWin(entry),{
   type:'question',title:'清除浏览数据',
   message:'清除「'+displayName(m)+'」的浏览数据？',
   detail:'只影响该身份。清除 Cookie 与站点数据会退出该身份在各网站的登录。',
   buttons:['清除缓存','清除历史记录','清除 Cookie 与站点数据','取消'],defaultId:3,cancelId:3})
 const ses=session.fromPartition(m.partition)
 try{
   if(response===0)await ses.clearCache()
   else if(response===1){browserStore.clearHistory(m.id);pushPanel()}
   else if(response===2)await ses.clearStorageData()
 }catch{}
}
function browserMenu(entry){
 const tab=activeTabOf(entry)
 if(!tab)return
 const wc=tab.view.webContents
 const url=tab.hasPage?wc.getURL():''
 const zoomPct=Math.round(wc.getZoomFactor()*100)
 popup(entry.win,entry.win.webContents,[
   {label:'新建标签页',accelerator:'CmdOrCtrl+T',click:()=>userNewTab(entry,tab.member)},
   {label:'分离当前标签为独立窗口',enabled:entry.tabs.length>1,click:()=>detachTab(entry,tab.id)},
   {label:entry.mode==='front'?'悬浮小窗':'恢复窗口',click:()=>setWindowMode(entry,entry.mode==='front'?'float':'front',{manual:true})},
   {type:'separator'},
   {label:'放大',accelerator:'CmdOrCtrl+=',click:()=>sendTo(entry,{zoom:zoom(wc,.1,entry)})},
   {label:'缩小',accelerator:'CmdOrCtrl+-',click:()=>sendTo(entry,{zoom:zoom(wc,-.1,entry)})},
   {label:'恢复缩放',accelerator:'CmdOrCtrl+0',click:()=>sendTo(entry,{zoom:zoom(wc,0,entry)})},
   {label:'在页面中查找',accelerator:'CmdOrCtrl+F',click:()=>{entry.win.webContents.focus();sendTo(entry,{focusFind:true})}},
   {type:'separator'},
   {label:browserStore.isFavorite(tab.member.id,url)?'取消收藏此页':'收藏此页',accelerator:'CmdOrCtrl+D',enabled:/^https?:\/\//i.test(url),click:()=>toggleFavorite(entry)},
   {label:tabMuted(tab)?'开启声音（当前标签）':'网页静音（当前标签）',click:()=>{tab.muteState=winPolicy.userToggleMuteState(tab.muteState);applyTabMute(tab);sendTabs(entry,true);aiUi(entry);pushAiViews(entry)}},
   {label:'历史记录',accelerator:'CmdOrCtrl+H',click:()=>showPanel(entry,'history')},
   {label:'下载',accelerator:'CmdOrCtrl+J',click:()=>showPanel(entry,'downloads')},
   {type:'separator'},
   {label:'在系统浏览器中打开',enabled:/^https?:\/\//i.test(url),click:()=>shell.openExternal(url)},
   {label:'复制链接',enabled:/^https?:\/\//i.test(url),click:()=>clipboard.writeText(url)},
   {type:'separator'},
   {label:'下载与保存位置',click:()=>{presentMain();notify('',{focus:'downloadSettings'})}},
   {label:'清除浏览数据…',click:()=>clearBrowsingData(entry)}
 ])
}
// ===== 历史/收藏/下载面板:预热复用单窗口,点外/Esc 收起 =====
let panel=null
function ensurePanel(owner){
 if(panel&&!panel.win.isDestroyed())return panel
 const win2=new BrowserWindow({parent:owner&&!owner.isDestroyed()?owner:undefined,frame:false,transparent:true,backgroundColor:'#00000000',show:false,
  resizable:false,skipTaskbar:true,hasShadow:false,width:440,height:592,
  webPreferences:{...safe,backgroundThrottling:false,partition:'local-panel',preload:path.join(__dirname,'panel-preload.cjs'),additionalArguments:['--app-theme='+ui.settings.theme]}})
 const entry={win:win2,ready:false,owner:null,kind:'history',memberId:null,host:null,source:null,lastHideAt:0,lastKind:'',lastOwner:null,lastKey:''}
 panel=entry
 const wc=win2.webContents
 wc.setWindowOpenHandler(()=>({action:'deny'}))
 wc.on('will-navigate',e=>e.preventDefault())
 win2.on('blur',()=>{if(panel===entry&&win2.isVisible())hidePanel()})
 win2.once('closed',()=>{if(panel===entry)panel=null})
 wc.once('render-process-gone',()=>{if(panel===entry)panel=null;if(!win2.isDestroyed())win2.destroy()})
 win2.loadURL(panelUrl).then(()=>{
   entry.ready=true
   if(win2.isVisible())pushPanel() // 主窗口下载面板 owner 为空,加载完同样要推状态
 }).catch(()=>{if(panel===entry)panel=null;if(!win2.isDestroyed())win2.destroy()})
 return entry
}
function warmupPanel(owner){try{ensurePanel(owner)}catch{}}
function panelMember(){
 const m=panel&&members.get(panel.memberId)
 return m&&!m.hidden?m:null
}
function panelState(){
 const entry=panel.owner,tab=entry&&activeTabOf(entry)
 const m=panelMember()
 if(!m||(entry&&(!tab||tab.member.id!==m.id)))return null
 const withFav=items=>items.map(x=>{
   let favicon=''
   try{favicon=faviconCache.get(new URL(x.url).origin)||''}catch{}
   return {...x,favicon}
 })
 let items=[]
 if(panel.kind==='history')items=withFav(browserStore.history(m.id))
 else if(panel.kind==='favorites')items=withFav(browserStore.favorites(m.id))
 else items=downloads.state().items.filter(x=>!x.memberId||x.memberId===m.id)
 const url=tab&&tab.hasPage?tab.view.webContents.getURL():'' // 协作中心下载面板 owner 为空、无 tab,不可解引用
 return {kind:panel.kind,member:displayName(m),color:memberColor(m),items,
   currentUrl:/^https?:\/\//i.test(url)?url:'',currentFaved:browserStore.isFavorite(m.id,url)}
}
function pushPanel(){
 if(!panel||panel.win.isDestroyed()||!panel.ready)return
 if(!panel.win.isVisible()&&!panel._awaitPaint)return
 if(!panelMember())return hidePanel()
 if(panel.owner){
   const tab=activeTabOf(panel.owner)
   if(!tab||tab.member.id!==panel.memberId)return hidePanel()
 }else if(!panel.host||panel.host.isDestroyed())return hidePanel()
 const state=panelState()
 if(state)panel.win.webContents.send('panel-state',{...state,theme:ui.settings.theme})
}
function hidePanel(){
 if(!panel||panel.win.isDestroyed())return
 panel.lastHideAt=Date.now();panel.lastKind=panel.kind;panel.lastOwner=panel.owner;panel.lastKey=panel.source+':'+panel.memberId+':'+panel.kind
 panel._awaitPaint=null;clearTimeout(panel._paintTimer)
 if(panel.win.isVisible())panel.win.hide()
}
function showPanel(entry,kind){
 const tab=entry&&activeTabOf(entry)
 if(!tab)return
 showPanelFor({owner:entry,host:hostWin(entry),memberId:tab.member.id,kind,source:'browser',top:entry.chromeH||88})
}
// 主窗口(多标签 AI 会话)顶栏下载按钮与浏览器工具栏共用同一下载面板:
// source 区分宿主,面板内容按 memberId 隔离,定位贴合触发按钮(anchor 为按钮在宿主内容区的矩形)。
function showMainDownloadPanel(memberId,anchor){
 const m=members.get(memberId)
 if(!m||m.hidden||!win||win.isDestroyed())return false
 showPanelFor({owner:null,host:win,memberId,kind:'downloads',source:'main',anchor})
 return true
}
function showPanelFor({owner,host,memberId,kind,source,top,anchor}){
 if(!host||host.isDestroyed())return
 const p=ensurePanel(host)
 const key=source+':'+memberId+':'+kind
 if(p.win.isVisible()&&p.owner===owner&&p.kind===kind&&p.memberId===memberId&&p.source===source)return hidePanel()
 if(p._awaitPaint&&p.owner===owner&&p.kind===kind&&p.memberId===memberId&&p.source===source)return hidePanel() // 待显示时再点=取消
 // 点工具栏按钮时面板先因失焦收起,随后的 click 不应立刻重开(当作收起)。
 if(Date.now()-p.lastHideAt<300&&p.lastKey===key&&p.lastOwner===owner)return
 p.owner=owner;p.kind=kind;p.memberId=memberId;p.host=host;p.source=source
 const b=host.getBounds()
 const area=screen.getDisplayMatching(b).workArea
 const width=Math.min(440,area.width-16)
 const height=Math.min(592,Math.max(352,area.height-104))
 const clamp=(v,start,end)=>Math.max(start,Math.min(v,end))
 const ax=anchor&&Number.isFinite(anchor.right)?b.x+anchor.right-width+18:b.x+b.width-width+4
 const ay=anchor&&Number.isFinite(anchor.bottom)?b.y+anchor.bottom-16:b.y+(top||88)-14
 const x=clamp(ax,area.x+8,area.x+area.width-width-8)
 const y=clamp(ay,area.y+8,area.y+area.height-height-8)
 const wasVisible=p.win.isVisible()
 try{
   if(p.win.getParentWindow()!==host)p.win.setParentWindow(host)
   p.win.setBounds({x,y,width,height})
 }catch{}
 if(p.ready){
   const state=panelState()
   if(state){
     if(wasVisible){p.win.webContents.send('panel-state',state);p.win.focus();return}
     const token=Date.now()+Math.random()
     p._awaitPaint=token
     p.win.webContents.send('panel-state',{...state,token})
     clearTimeout(p._paintTimer)
     p._paintTimer=setTimeout(()=>{if(panel===p&&p._awaitPaint===token){p._awaitPaint=null;if(!p.win.isDestroyed()){p.win.show();p.win.focus()}}},260)
     return
   }
 }
 p.win.show();p.win.focus()
}
ipcMain.handle('browser-panel',async(e,d)=>{
 if(!panel||e.sender!==panel.win.webContents||e.senderFrame!==e.sender.mainFrame||e.senderFrame.url!==panelUrl)return false
 const entry=panel.owner,tab=entry&&activeTabOf(entry)
 const host=panel.host||(entry&&hostWin(entry))
 if(!host||host.isDestroyed()||!panelMember())return false
 if(d.op==='ready'){panel.ready=true;pushPanel();return true}
 if(d.op==='painted'){
   if(panel._awaitPaint&&d.token===panel._awaitPaint){
     panel._awaitPaint=null;clearTimeout(panel._paintTimer)
     if(!panel.win.isDestroyed()){panel.win.show();panel.win.focus()}
   }
   return true
 }
 if(d.op==='close'){hidePanel();if(tab&&tab.hasPage&&!aiLocked(entry))tab.view.webContents.focus();else if(!entry&&!host.webContents.isDestroyed())host.webContents.focus();return true}
 const m=panelMember()
 if(panel.kind!=='downloads'&&!tab)return false
 switch(d.op){
  case 'open':
   if(tab&&/^https?:\/\//i.test(d.url||'')){hidePanel();navigateTab(tab,d.url)}
   return true
  case 'remove':
   if(panel.kind==='history')browserStore.removeHistory(m.id,String(d.url))
   else if(panel.kind==='favorites'){browserStore.removeFavorite(m.id,String(d.url));sendActive(entry)}
   pushPanel();return true
  case 'clear':
   if(panel.kind==='history')browserStore.clearHistory(m.id)
   else if(panel.kind==='downloads')await downloads.command({op:'clearDownloads',memberId:m.id},host)
   pushPanel();return true
  case 'favoriteCurrent':if(entry)toggleFavorite(entry);pushPanel();return true
  case 'openFolder':
   try{await downloads.command({op:'openDownloads'},host)}catch{}
   return true
  case 'pause':await downloads.command({op:'pauseDownload',id:d.id},host).catch(()=>{});pushPanel();return true
  case 'cancel':await downloads.command({op:'cancelDownload',id:d.id},host).catch(()=>{});pushPanel();return true
  case 'reveal':await downloads.command({op:'reveal',id:d.id},host).catch(()=>{});return true
  case 'openFile':await downloads.command({op:'openFile',id:d.id},host).catch(()=>{});return true
  case 'removeDownload':await downloads.command({op:'removeDownload',id:d.id},host).catch(()=>{});pushPanel();return true
  default:return false
 }
})
const validOrigin=(e,origin)=>{
  try{return new URL(e.senderFrame?.url||e.sender.getURL()).origin===origin&&/^https?:\/\//.test(origin)}catch{return false}
}
// Generic website passwords apply everywhere, including the member's own
// Muse page: resolve the member from a browser tab or the member main view.
function credentialMember(wc){
  const found=findTabByWc(wc)
  if(found)return {m:found.tab.member,host:hostWin(found.entry)}
  const m=sources.get(wc.id)?.m
  return m&&!m.hidden?{m,host:win}:null
}
ipcMain.handle('site-credential-offer',(e,origin)=>{
  const found=credentialMember(e.sender)
  if(!found||!validOrigin(e,origin))return null
  try{return {accounts:vault.siteAccounts(found.m.id,origin).map(c=>c.login)}}catch{return null}
})
ipcMain.handle('site-credential-fill',(e,origin,login)=>{
  const found=credentialMember(e.sender)
  if(!found||!validOrigin(e,origin))return null
  try{
    const c=vault.siteGet(found.m.id,origin,typeof login==='string'?login:undefined)
    return c?{login:c.login,password:c.password}:null
  }catch{return null}
})
ipcMain.on('site-credential-captured',async(e,d)=>{
  try{fs.appendFileSync(path.join(home,'automation-log.jsonl'),JSON.stringify({at:new Date().toISOString(),action:'site-capture',origin:d?.origin,hasLogin:!!d?.login})+'\n')}catch{}
  const found=credentialMember(e.sender)
  if(!found||!validOrigin(e,d?.origin))return
  const m=found.m,origin=d.origin
  let existing=null
  try{
    if(vault.siteNever(m.id,origin))return
    existing=vault.siteGet(m.id,origin,d.login)
  }catch(err){try{fs.appendFileSync(path.join(home,'automation-log.jsonl'),JSON.stringify({at:new Date().toISOString(),action:'site-load-error',error:String(err?.message||err),encryption:vault.safe.isEncryptionAvailable()})+'\n')}catch{};return}
  if(existing&&existing.login===d.login&&existing.password===d.password)return
  const host=new URL(origin).host
  const {response}=test&&process.env.LAB_DIALOG_RESPONSE!==undefined?{response:Number(process.env.LAB_DIALOG_RESPONSE)}:await dialog.showMessageBox(found.host,{
    type:'question',title:'保存密码',
    message:(existing?'更新':'保存')+' '+host+' 的账号密码到「'+displayName(m)+'」？',
    detail:'账号:'+d.login+'\n仅保存在本机加密密码箱,按身份隔离。',
    buttons:['保存','不保存','永不保存该站'],defaultId:0,cancelId:1})
  try{
    if(response===0)vault.siteSave(m.id,origin,d)
    else if(response===2)vault.siteSetNever(m.id,origin)
    fs.appendFileSync(path.join(home,'automation-log.jsonl'),JSON.stringify({at:new Date().toISOString(),action:'site-save',response})+'\n')
  }catch(err){try{fs.appendFileSync(path.join(home,'automation-log.jsonl'),JSON.stringify({at:new Date().toISOString(),action:'site-save-error',error:String(err?.message||err)})+'\n')}catch{}}
})
ipcMain.handle('ai-overlay',async(e,d)=>{
 for(const entry of browserWindows.values()){
   if((entry.capsuleView&&e.sender===entry.capsuleView.webContents)||(entry.floatTopView&&e.sender===entry.floatTopView.webContents)){
     if(d.op==='floatRestore')return setWindowMode(entry,'front',{manual:true})
     if(d.op==='floatMinimize'){const h=hostWin(entry);if(h&&!h.isDestroyed())h.minimize();return true}
     if(d.op==='toggleMute'){const t=activeTabOf(entry);if(t){t.muteState=winPolicy.userToggleMuteState(t.muteState);applyTabMute(t);sendTabs(entry,true);aiUi(entry);pushAiViews(entry)}return true}
     if(d.op==='takeover'||d.op==='returnControl'){
       if(entry.mode==='float')return false // 悬浮无接管入口,恢复窗口才能接管
       setPaused(entry,d.op==='takeover');return true}
     return false
   }
 }
 return false
})
ipcMain.handle('browser',async(e,d)=>{
 const entry=browserWindows.get(e.sender.id)
 if(!entry||e.senderFrame!==e.sender.mainFrame||e.senderFrame.url!==browserUrl)throw Error()
 const tab=activeTabOf(entry)
 if(entry.win.isDestroyed()||!tab)return false
 const wc=tab.view.webContents
 if(wc.isDestroyed())return false
 const nav=wc.navigationHistory
 switch(d.op){
  case 'ready':sendTabs(entry);sendActive(entry);sendTo(entry,{downloads:downloads.state(),windowMode:entry.mode,paused:entry.paused,operating:!!entry.session,locked:aiLocked(entry),maximized:entry.win.isMaximized()});return true
  case 'chrome':
   if(Number.isFinite(d.height)&&d.height>=80&&d.height<=240){entry.chromeH=Math.round(d.height);fitBrowser(entry)}
   return true
  case 'go':return navigateTab(tab,resolveInput(d.text))
  case 'search':return navigateTab(tab,'https://www.baidu.com/s?wd='+encodeURIComponent(String(d.text||'').trim()))
  case 'zoom':if(![-.1,0,.1].includes(d.delta))return false;sendTo(entry,{zoom:zoom(wc,d.delta,entry)});return true
  case 'newTab':case 'new':userNewTab(entry,tab.member);return true
  case 'closeTab':return closeTab(entry,d.tabId||tab.id)
  case 'activateTab':return activateTab(entry,d.tabId)
  case 'tabMenu':tabMenu(entry,d.tabId);return true
  case 'menu':browserMenu(entry);return true
  case 'panel':showPanel(entry,['history','favorites','downloads'].includes(d.kind)?d.kind:'history');return true
  case 'setMode':return setWindowMode(entry,d.mode,{manual:true})
  // 自绘窗口按钮:锁定期间也可点(最小化/最大化/关闭不受锁定影响)
  case 'winMin':{const host=hostWin(entry);try{host.setSkipTaskbar(false);host.setMinimizable(true)}catch{}
   entry.userMinimized=true;host.minimize();return true}
  case 'winMax':if(entry.mode==='float')return setWindowMode(entry,'front',{manual:true})
   if(entry.win.isMaximized())entry.win.unmaximize();else entry.win.maximize();return entry.win.isMaximized()
  case 'winClose':entry.win.close();return true
  case 'floatExpand':return setWindowMode(entry,'float',{manual:true})
  case 'takeover':setPaused(entry,true);return true
  case 'returnControl':setPaused(entry,false);return true
  case 'toggleFavorite':return toggleFavorite(entry)
  case 'home':
   tab.hasPage=false;tab.error=false;tab.title='新建网页';tab.favicon=''
   wc.loadURL('about:blank').catch(()=>{})
   fitBrowser(entry);sendTabs(entry);sendActive(entry)
   if(!aiLocked(entry))entry.win.webContents.focus()
   return true
  case 'downloads':showPanel(entry,'downloads');return true
  case 'back':if(nav?.canGoBack())nav.goBack();return true
  case 'forward':if(nav?.canGoForward())nav.goForward();return true
  case 'reload':if(tab.error)return navigateTab(tab,tab.target);wc.reload();return true
  case 'stop':wc.stop();return true
  case 'find':wc.findInPage(String(d.text||''),{forward:d.forward!==false,findNext:!!d.next});return true
  case 'findStop':wc.stopFindInPage('clearSelection');return true
  case 'findBar':entry.findOpen=!!d.open;fitBrowser(entry);if(!d.open&&!aiLocked(entry))wc.focus();return true
  default:throw Error()
 }
})
// 自动化定位:tabId / 身份+URL / 旧调用(身份最近标签)
function resolveAutomationTab(m,d){
 if(d.tabId){
   for(const entry of browserWindows.values()){
     if(entry.owner!=='ai')continue
     const tab=entry.tabs.find(t=>t.id===d.tabId)
     if(tab)return tab.member===m?{entry,tab}:null
   }
   return null
 }
 const mine=[]
 for(const entry of browserWindows.values()){
   if(entry.owner!=='ai')continue
   for(const tab of entry.tabs)if(tab.member===m&&!tab.view.webContents.isDestroyed())mine.push({entry,tab})
 }
 if(!mine.length)return null
 if(d.url&&d.action!=='goto'){
   const hit=[...mine].reverse().find(({tab})=>tab.view.webContents.getURL()===d.url)
     ||[...mine].reverse().find(({tab})=>tab.view.webContents.getURL().includes(d.url))
   if(hit)return hit
 }
 const activeMine=[...mine].reverse().find(({entry,tab})=>entry.activeTabId===tab.id)
 return activeMine||mine.at(-1)
}
function listAutomationTabs(m){
 const out=[]
 for(const entry of browserWindows.values()){
   if(entry.owner!=='ai')continue
   for(const tab of entry.tabs)if(tab.member===m&&!tab.view.webContents.isDestroyed())
     out.push({tabId:tab.id,member:m.code,label:displayName(m),url:tab.view.webContents.getURL(),
       title:tab.title,active:entry.activeTabId===tab.id,owner:'ai',muted:tabMuted(tab)})
 }
 return out
}
const colors=()=>nativeTheme.shouldUseDarkColors?{color:'#17171a',symbolColor:'#eef0fa'}:{color:'#fcfcfc',symbolColor:'#33374b'}
// 二次启动(再次双击图标/快捷方式)永远把已有窗口带出来,包括静默启动隐藏时。
app.on('second-instance',()=>presentMain())
app.whenReady().then(async()=>{
 ensureTray() // 托盘先于主窗口常驻,静默启动时它是唯一的入口
 // 图标自愈:用户选过图标(.applied 标记)或当前非默认时,启动即重申
 // 窗口/托盘/快捷方式,覆盖更新或快捷方式被改回后自动恢复;从未选过
 // 则不碰任何快捷方式,保持旧行为。
 if(ui.settings.appIcon!=='black'||fs.existsSync(path.join(iconDir,'.applied')))
  applyAppIcon()
 syncLoginItemArgs()
 let downloadsBase
 try{downloadsBase=app.getPath('downloads')}catch{downloadsBase=path.join(home,'Downloads');fs.mkdirSync(downloadsBase,{recursive:true})}
 downloads=new Downloads(home,downloadsBase,{dialog,shell},updateDownloads)
 installDownloads((event,item,wc)=>{
   const host=findTabByWc(wc)
   if(closing||!host&&!sources.has(wc.id))return event.preventDefault()
   downloads.start(event,item,host?hostWin(host.entry):win,host?.tab.member.id||sources.get(wc.id)?.m.id||null)
 })
 vault=new Vault(home,safeStorage)
 db=new Accounts(home)
 db.cleanupEmpty() // drop never-logged-in empty accounts (e.g. added then closed)
 for(const m of db.list())members.set(m.id,m)
 ui.opened=ui.opened.filter(id=>members.has(id))
 if(ui.fileWhitelist===null){
   // 旧版每成员白名单 -> 全局并集去重;之后以全局为准,删空也不会再迁移回来。
   ui.fileWhitelist=unionWhitelist([...members.values()].map(m=>m.fileWhitelist))
   saveUi(true)
 }
 const automation=startAutomation({home,getWhitelist:()=>ui.fileWhitelist||[],
   getMember:key=>[...members.values()].find(m=>!m.hidden&&(m.id===key||m.code===key||museNameOf(m.snapshot)===key||displayName(m)===key))||null,
   resolveTab:(m,d)=>resolveAutomationTab(m,d),
   listTabs:m=>listAutomationTabs(m),
   openEntry:(m,url,opts)=>openBrowser(m,url&&/^https?:\/\//i.test(url)?url:undefined,{...(opts||{}),automation:true}),
   prepareAutomation:(entry,tab,d)=>{
     // 本操作请求的模式在操作开始前应用(视口先定型再 locate);若已有并发
     // 操作进行中(operating>0),decideModeChange 延后到其结束再应用。
     try{if(d.mode||d.windowMode)setWindowMode(entry,d.mode||d.windowMode,{})}catch(e){logCrash('prepare-mode',e)}
     entry.operating++
     // 不再切换 setFocusable 做焦点护栏(会让窗口从任务栏/Alt+Tab 消失);
     // CDP 输入不激活宿主窗口,Agent 也不主动 show/focus。
     try{startSession(entry)}catch(e){logCrash('prepare-session',e)}
   },
   peekPaused:m=>{for(const b of browserWindows.values())
     if(b.owner==='ai'&&!b.win.isDestroyed()&&b.paused&&b.tabs.some(t=>t.member===m))return true;return false},
   finishAutomation:entry=>{
     // 操作结束/报错/超时都不改音量:静音与否由用户决定,Agent 不覆盖
     entry.operating=Math.max(0,entry.operating-1)
     if(entry.operating===0){applyPendingMode(entry);relayout(entry,'operating-end');scheduleSessionEnd(entry)} // 操作中延后的模式切换此时应用,并重申 zoom
     aiUi(entry)
   },
   startSession:entry=>startSession(entry),
   endSession:entry=>endSession(entry),
   isPaused:entry=>!!entry.paused,
   setMode:(entry,mode)=>setWindowMode(entry,mode,{}),
   log:entry=>{try{fs.appendFileSync(path.join(home,'automation-log.jsonl'),JSON.stringify({at:new Date().toISOString(),...entry})+'\n')}catch{}}
 })
 relay=new RelayClient(home,safeStorage,{execute:automation.execute,
   controllerFile:test?path.join(home,'controller.json'):path.join(app.getPath('home'),'.collab-relay','controller.json'),
   log:entry=>{try{fs.appendFileSync(path.join(home,'automation-log.jsonl'),JSON.stringify({at:new Date().toISOString(),...entry})+'\n')}catch{}}})
 relay.start()
 const wb=ui.window&&[ui.window.x,ui.window.y,ui.window.width,ui.window.height].every(Number.isFinite)
   ?{x:Math.round(ui.window.x),y:Math.round(ui.window.y),width:Math.max(580,Math.round(ui.window.width)),height:Math.max(530,Math.round(ui.window.height))}:{}
 applyTheme()
 win=new BrowserWindow({width:1360,height:900,...wb,show:!silentLaunch,skipTaskbar:false,focusable:true,minimizable:true,maximizable:true,minWidth:580,minHeight:530,titleBarStyle:'hidden',titleBarOverlay:{height:42,...colors()},title:'Muse 协作工作台',icon:currentWindowIcon(),
    webPreferences:{...safe,partition:'local-shell',preload:path.join(__dirname,'preload.cjs'),additionalArguments:['--app-theme='+ui.settings.theme]}})
 if(ui.window?.maximized){if(silentLaunch)pendingMaximize=true;else win.maximize()}
 nativeTheme.on('updated',()=>{
   if(closing)return
   for(const b of browserWindows.values())if(!b.win.isDestroyed())fitBrowser(b)
 })
 win.removeMenu()
 warmupMenu(win)
 win.on('resize',()=>{memberViews.resize();captureUi();saveUi()})
 win.on('move',()=>{captureUi();saveUi()})
 win.on('maximize',()=>{captureUi();saveUi()})
 win.on('unmaximize',()=>{captureUi();saveUi()})
 captureUi();saveUi()
 win.webContents.on('before-input-event',shortcut)
 attachContextMenu(win.webContents)
 win.on('close',e=>{
   // 关闭按钮动作=最小化到系统托盘:只隐藏主窗口,程序/下载/浏览器窗口继续运行。
   if(!quitting&&ui.settings.closeAction==='tray'){
     e.preventDefault();captureUi();saveUi(true);ensureTray();win.hide();return
   }
   if(!closing&&downloads.state().items.some(r=>r.active)){
     if(dialog.showMessageBoxSync(win,{type:'question',message:'仍有文件正在下载，退出将中断下载。',buttons:['继续下载','退出'],defaultId:0,cancelId:0})!==1){e.preventDefault();quitting=false;return}
   }
   captureUi();saveUi(true);closing=true;runner.stop();alerts.clear()
 })
 win.webContents.setWindowOpenHandler(()=>({action:'deny'}))
 win.webContents.on('will-navigate',e=>e.preventDefault())
 win.on('closed',()=>{memberViews.shutdown();try{db.close()}catch{};app.quit()})
 ipcMain.handle('desk',async(e,d)=>{
   if(closing||!win||win.isDestroyed()||win.webContents.isDestroyed()||e.sender!==win.webContents||e.senderFrame!==win.webContents.mainFrame||e.senderFrame.url!==url)throw Error()
   try{return await handle(d)}catch{return {error:true}}
 })
 await win.loadURL(url)
 if(pendingPresent)presentMain()
 notify('',{appVersion:app.getVersion()})
 // 启动即按当前策略放置成员页:保活时全部已登录成员错峰预建,不等点开。
 memberViews.start()
 pushUpdateState()
 // 启动空闲时自动检查一次更新(不阻塞启动;测试模式不联网)
 if(!test)setTimeout(()=>{checkForUpdate().catch(()=>{})},8000)
 if(!test){setTimeout(schedule,3000);setInterval(schedule,60000)}
}).catch(()=>{dialog.showErrorBox('协作工作台','启动失败。请检查账号库和本地环境，原始数据已保留。');app.quit()})
app.on('before-quit',()=>{captureUi();saveUi(true)})
// will-quit 在所有窗口关闭、退出已成定局时才触发;before-quit 时退出可能被
// 下载确认框取消,那时销毁托盘会让还在运行的程序失去图标。
app.on('will-quit',()=>destroyTray())
app.on('window-all-closed',()=>app.quit())
