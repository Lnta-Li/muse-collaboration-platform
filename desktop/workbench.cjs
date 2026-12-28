const {app,Notification,BrowserWindow,WebContentsView,ipcMain,dialog,clipboard,shell,screen,session}=require('electron')
const {popup,warmup:warmupMenu}=require('./menu.cjs')
const {nativeTheme,safeStorage}=require('electron')
const {Vault,credentials}=require('./vault.cjs')
const {BrowserStore}=require('./browser-store.cjs')
const {RelayClient}=require('./relay-client.cjs')
const {randomUUID}=require('node:crypto')
const {startAutomation}=require('./automation.cjs')
const {signIn}=require('./signin.cjs')
const fs=require('node:fs'),path=require('node:path')
const {pathToFileURL}=require('node:url')
const test=process.argv.includes('--ui-test')
const home=test?process.env.LAB_HOME:path.join(process.env.LOCALAPPDATA,'MuseCollaborationLab','v1')
if(test && !fs.existsSync(path.join(home,'.isolated-test')))throw Error('Test profile required')
fs.mkdirSync(home,{recursive:true})
// 全局兜底:未捕获异常只记日志不弹系统错误框不崩(窗口关闭后定时推送等竞态)
const logCrash=(kind,e)=>{try{fs.appendFileSync(path.join(home,'error.log'),
 JSON.stringify({at:new Date().toISOString(),kind,error:String(e&&e.stack||e)})+'\n')}catch{}}
process.on('uncaughtException',e=>logCrash('uncaughtException',e))
process.on('unhandledRejection',e=>logCrash('unhandledRejection',e))
const {installDownloads,prefs,restrict,isMuse,initPermissions,getPermissions,setPermission}=require('./sessions.cjs')
initPermissions(home)
app.setPath('userData',home)
app.setPath('sessionData',home)
app.setAppLogsPath(path.join(home,'logs'))
if(process.platform==='win32')app.setAppUserModelId('com.muse.collaboration-workbench')
app.enableSandbox()
if(!app.requestSingleInstanceLock()){app.quit();return}
const url=pathToFileURL(path.join(__dirname,'workspace.html')).href
const {Accounts}=require('./accounts.cjs')
const {read,portrait}=require('./reader.cjs')
const {video,result,remaining,exhausted}=require('./quota.cjs')
const {queue,due,interval,MIN,HOUR}=require('./schedule.cjs')
const members=new Map(),views=new Map(),sources=new Map()
let db,win,active,activeId=null,closing=false,vault,signing=false,relay=null
// 上次关闭状态：打开的标签及顺序、激活标签、协作中心模式、各标签页面、窗口位置
const stateFile=path.join(home,'ui-state.json')
let ui={opened:[],activeId:null,mode:false,urls:{},window:null}
try{
 const saved=JSON.parse(fs.readFileSync(stateFile,'utf8'))
 if(saved&&typeof saved==='object')ui={...ui,...saved,
  opened:Array.isArray(saved.opened)?saved.opened.filter(id=>typeof id==='string'):[],
  urls:saved.urls&&typeof saved.urls==='object'?saved.urls:{}}
}catch{}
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
function museUrl(u){
 try{
   const x=new URL(u)
   if(x.origin!=='https://muse.ai'||x.username||x.password||/^\/(auth|login|oauth|reset|verify)(\/|$)/i.test(x.pathname))return null
   for(const key of [...x.searchParams.keys()])if(/token|password|secret|signature|^code$|session|^state$/i.test(key))x.searchParams.delete(key)
   if(/token|password|secret|signature|code=/i.test(x.hash))x.hash=''
   return x.href
 }catch{return null}
}
function captureUi(){
 for(const [id,v] of views){
   if(v.webContents.isDestroyed())continue
   const u=museUrl(v.webContents.getURL())
   if(u)ui.urls[id]=u
 }
 if(win&&!win.isDestroyed())ui.window={...win.getBounds(),maximized:win.isMaximized()}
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
function activateMember(id){
 if(closing||!win||win.isDestroyed()||!members.has(id)||members.get(id).hidden)return
 if(win.isMinimized())win.restore()
 win.show();win.focus()
 notify(id,{activate:true})
}
const alerts=new AccountAlerts({
 enabled:id=>!closing&&getPermissions().notifications&&!members.get(id)?.hidden&&
    (activeId!==id||!win.isFocused()||win.isMinimized()),
 focus:activateMember,
 show:(id,kind,click)=>{
   if(!Notification.isSupported())return
   const n=new Notification({title:memberLabel(members.get(id)),body:kind==='complete'?'任务已完成 · 点击查看':'有新消息 · 点击查看',icon:path.join(__dirname,'assets','icon.png')})
   n.on('click',click)
   n.on('failed',()=>notify('',{error:'请检查 Windows 通知设置'}))
   n.show()
   return n
 }
})
function incoming(m,kind,count=true){
 if(m.hidden||closing)return
 if(m.id!==activeId||!win.isFocused()||win.isMinimized())notify(m.id,{unread:count})
 alerts.receive(m.id,kind)
}
const titleCounts=new Map()
const loginFixture=test?pathToFileURL(path.join(__dirname,'login-test.html')).href:null
const safe={sandbox:true,contextIsolation:true,nodeIntegration:false,devTools:false,webSecurity:true}
function notify(id,state){
 if(win&&!win.isDestroyed()&&!win.webContents.isDestroyed())win.webContents.send('workspace',id,state)
}
function snapshot(m){
 const {video:v,...info}=m.snapshot
 const {seen,...publicVideo}=v||{}
 return {...info,video:{...publicVideo,percent:remaining(v)},interval:interval(m),avatar:m.snapshot.avatarKind==='muse-blob-v2'?m.avatar:null}
}
function update(m,q,avatar){
 if(closing||m.hidden)return
 if(db.save(m,q,avatar))notify(m.id,{snapshot:snapshot(m)})
}
const runner=queue(async(id,job)=>{
 const m=members.get(id)
 if(!m||m.hidden||closing)return
 const before=m.snapshot
 const needName=!before.name||before.state==='需登录'||Date.now()-before.nameAt>=6*HOUR||(!before.email&&Date.now()-(before.emailAt||0)>=6*HOUR)
 let data={}
 const wc=views.get(id)?.webContents
 if(!job.quota&&wc&&isMuse(wc)){
   data=await portrait(wc,false,true).catch(()=>({}))
 }
 if(job.quota||!data.avatar||needName)
   data=await read(m.partition,test?pathToFileURL(path.join(__dirname,'settings-test.html')).href:null,{...job,needName})
 if(closing||m.hidden)return
 const {name,email,avatar,...fields}=data
 const old=m.snapshot,now=Date.now()
 const changed=old.email&&email?old.email.toLowerCase()!==email.toLowerCase():old.name&&name&&old.name!==name
 const previous=changed?{}:old
 const q={...previous,...fields}
 if(name){q.name=name;q.nameSource='profile';q.nameAt=now}
 if(email)q.email=email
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
 update(m,q,avatar||(!changed?m.avatar:null))
},notify)
function request(m,reason){
 if(!m||m.hidden||closing)return
 const job=due(m,Date.now(),reason)
 if(m.snapshot.portraitVersion!==2&&!runner.ids().includes(m.id))job.identity=true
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
   if(!test&&(!m.snapshot.at||m.snapshot.state==='需登录'||!m.avatar)&&!runner.ids().includes(m.id))request(m,'login')
 }})
 wc.on('did-start-navigation',e=>{if(e.isMainFrame&&!e.isSameDocument)ready=false})
 wc.once('destroyed',()=>sources.delete(wc.id))
}
const passwordPrompts=new Map()
ipcMain.on('password-confirmed',e=>{
 if(closing||!win||win.isDestroyed()||e.senderFrame!==e.sender.mainFrame)return
 const host=findTabByWc(e.sender)
 const m=host?.tab.member||sources.get(e.sender.id)?.m
 if(!m||m.hidden)return
 const origin=new URL(e.senderFrame.url).origin
 if(!test&&!['https://muse.ai','https://www.muse.ai','https://auth.muse.ai','https://auth.meta.com','https://accountscenter.meta.com','https://accountscenter.facebook.com'].includes(origin))return
 if(Date.now()-(passwordPrompts.get(m.id)||0)<60000)return
 passwordPrompts.set(m.id,Date.now())
 win.show();win.focus();notify(m.id,{passwordChanged:true})
})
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
function zoom(wc,delta){
 const factor=delta===0?1:Math.min(3,Math.max(.5,Math.round((wc.getZoomFactor()+delta)*10)/10))
 wc.setZoomFactor(factor)
 return Math.round(factor*100)
}
const zoomKeys={Equal:.1,NumpadAdd:.1,Minus:-.1,NumpadSubtract:-.1,Digit0:0,Numpad0:0}
function shortcut(e,k){
 if(k.type!=='keyDown')return
 const code=k.code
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
  popup(host?.win||win,wc,items)
 }
}
function attachContextMenu(wc,member=null){wc.on('context-menu',(_e,p)=>contextMenu(wc,p,member))}
function fit(){
  if(!active||!win||win.isDestroyed())return
  const [width,height]=win.getContentSize()
  active.setBounds({x:0,y:42,width,height:Math.max(0,height-42)})
}
function hide(){
  if(active&&!active.webContents.isDestroyed())active.webContents.stopFindInPage('clearSelection')
  if(active&&!win.isDestroyed())win.contentView.removeChildView(active)
  active=null;activeId=null
}

function closeView(id){
 const v=views.get(id)
 if(!closing){ui.opened=ui.opened.filter(x=>x!==id);saveUi(true)}
 if(!v)return
 if(v===active)hide()
 views.delete(id);titleCounts.delete(id)
 try{if(!v.webContents.isDestroyed())v.webContents.close()}catch{}
}
function select(m,login=false){
 const id=m.id
 hide()
 if(!views.has(id)){
   const v=new WebContentsView({webPreferences:{...prefs(m.partition),preload:path.join(__dirname,'observe.cjs')}})
   views.set(id,v)
   const wc=v.webContents
   attach(m,wc)
   restrict(wc,()=>notify(id,{error:'已拦截外部跳转'}),false,true,u=>openBrowser(m,u))
   wc.on('before-input-event',shortcut)
   wc.on('found-in-page',(_e,result)=>{if(id===activeId)notify(id,{found:{current:result.activeMatchOrdinal,count:result.matches}})})
   attachContextMenu(wc,m)
   wc.on('page-title-updated',(_e,title)=>{
     const hit=String(title).match(/\((\d+)\)/)
     if(hit&&Number(hit[1])>0){
       const count=Math.min(99,Number(hit[1]))
       if(count>(titleCounts.get(id)||0))incoming(m,'message',count)
       else if(id!==activeId)notify(id,{unread:count})
       titleCounts.set(id,count)
     }
     else if(titleCounts.delete(id))notify(id,{unread:0})
   })
   wc.on('did-fail-load',(_e,c,_msg,_url,top)=>{if(top&&c!==-3)notify(id,{error:'加载失败 · 请刷新'})})
   wc.on('render-process-gone',()=>notify(id,{error:'页面已停止 · 请刷新'}))
   const remember=(_e,u)=>{const x=museUrl(u);if(x&&ui.urls[id]!==x){ui.urls[id]=x;saveUi()}}
   wc.on('did-navigate',remember)
   wc.on('did-navigate-in-page',remember)
   wc.loadURL(test?(login?loginFixture:'data:text/html,<p>Offline workspace '+m.code+'</p>'):(museUrl(ui.urls[id])||'https://muse.ai/')).catch(()=>{})
 }
 active=views.get(id);activeId=id;alerts.dismiss(id)
 ui.activeId=id;ui.mode=false
 if(!ui.opened.includes(id))ui.opened.push(id)
 saveUi(true)
 notify(id,{unread:0})
 if(win&&!win.isDestroyed())win.contentView.addChildView(active)
 fit()
 if(!active.webContents.isDestroyed())active.webContents.focus()
}
function model(){
 const list=[...members.values()]
 const opened=ui.opened.filter(id=>{const m=members.get(id);return m&&!m.hidden})
 return {members:list.map(({id,code,alias,main,hidden})=>({id,code,alias,main,hidden})),
 snapshots:Object.fromEntries(list.filter(m=>!m.hidden).map(m=>[m.id,snapshot(m)])),loading:runner.ids(),
 ui:{opened,cardSize:ui.cardSize,activeId:opened.includes(ui.activeId)?ui.activeId:null,mode:!!ui.mode}}
}
async function handle(d){
 if(d.op==='version')return {version:app.getVersion()}
 if(d.op==='accounts')return model()
 if(d.op==='vault')return vault.state()
 if(d.op==='loginHint'){
   const m=members.get(d.id)
   if(!m||m.hidden)throw Error()
   return m.snapshot.email||vault.loginHint(m.id)
 }
 if(d.op==='permissions')return getPermissions()
 if(d.op.startsWith('relay')){
   try{
     if(d.op==='relayState')return {ok:true,...relay.state()}
     if(d.op==='relaySave')return {ok:true,...relay.save(d)}
     if(d.op==='relayClear')return {ok:true,...relay.clear()}
     if(d.op==='relayTest')return await relay.test(d)
     // 复制控制令牌:主进程直接写剪贴板,令牌本体不进渲染进程。
     // scope='admin' 或成员编号;成员编号必须对应现有成员。
     if(d.op==='relayCopyToken'||d.op==='relayRotateToken'){
       const scope=String(d.scope||'')
       if(scope!=='admin'&&![...members.values()].some(m=>!m.hidden&&m.code===scope))
         return {ok:false,message:'成员不存在'}
       if(d.op==='relayCopyToken'){
         clipboard.writeText(relay.getControlToken(scope))
         return {ok:true}
       }
       return {ok:true,...await relay.rotateControlToken(scope)}
     }
   }catch(e){return {ok:false,message:String(e.message||e)}}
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
   const m=db.add(d.alias)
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
   const wc=active?.webContents
   if(!wc||wc.isDestroyed()||d.id!==activeId)return false
   if(!d.text)wc.stopFindInPage('clearSelection')
   else wc.findInPage(String(d.text).slice(0,256),{forward:d.forward!==false,findNext:!!d.next})
   if(d.close)wc.focus()
   return true
 }
 if(d.op==='center'){hide();ui.mode=true;saveUi(true);return true}
 if(d.op==='reload'){if(active&&!active.webContents.isDestroyed())active.webContents.reload();return true}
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
 if(!m||m.hidden&&!['restore','forget'].includes(d.op))throw Error()
 switch(d.op){
   case 'store':vault.save(m.id,d);return vault.state()
   case 'forget':vault.remove(m.id);return vault.state()
   case 'signin':{
     if(signing)throw Error()
     const saved=!!d.saved
     const c=saved?vault.use(m.id):credentials(d.login,d.password)
     delete d.password
     delete d.login
     select(m,true)
     const view=active
     if(test&&view.webContents.getURL()!==loginFixture)await view.webContents.loadURL(loginFixture)
     signing=true
     signIn(view.webContents,c,()=>active===view&&!closing,loginFixture)
       .then(status=>notify(m.id,{login:status})).finally(()=>{signing=false})
     return true
   }
   case 'select': select(m);break
   case 'close': if(m.main)throw Error();closeView(m.id);break
   case 'archive':
     db.hide(m,true);runner.drop(m.id);alerts.dismiss(m.id);closeView(m.id)
     for(const b of [...browserWindows.values()])
       for(const t of [...b.tabs])if(t.member===m)closeTab(b,t.id)
     break
   case 'restore':db.hide(m,false);if(!test)request(m,'timer');break
   case 'rename':db.rename(m,d.alias);break
  case 'sitePasswords':return vault.siteList(m.id)
  case 'sitePasswordDelete':vault.siteRemove(m.id,String(d.origin),d.login?String(d.login):undefined);return vault.siteList(m.id)
  case 'sitePasswordReveal':{
    const c=vault.siteGet(m.id,String(d.origin),d.login?String(d.login):undefined);if(!c)throw Error()
    return {origin:d.origin,login:c.login,password:c.password}
  }
  case 'whitelist':return m.fileWhitelist||[]
  case 'whitelistAdd':{
    const dir=String(d.dir||'').trim()
    if(!dir||!fs.existsSync(dir)||!fs.statSync(dir).isDirectory())throw Error('folder not found')
    return db.setWhitelist(m,[...(m.fileWhitelist||[]),path.resolve(dir)])
  }
  case 'whitelistRemove':return db.setWhitelist(m,(m.fileWhitelist||[]).filter(x=>x!==d.dir))
  case 'whitelistChoose':{
    const r=await dialog.showOpenDialog(win,{title:'选择允许访问的文件夹',properties:['openDirectory']})
    if(r.canceled||!r.filePaths[0])return m.fileWhitelist||[]
    return db.setWhitelist(m,[...(m.fileWhitelist||[]),r.filePaths[0]])
  }
   case 'video':update(m,{...m.snapshot,video:video(m.snapshot.video,d.action,d.at)});break
   default:throw Error()
 }
 return true
}

// ===== 内部浏览器:多标签窗口,每标签绑定成员身份(session partition 隔离) =====
// 新建默认同窗新标签;不同身份可同窗共存,标签以备注名+颜色标识防串号。
const browserWindows=new Map() // shell webContents id -> entry
let lastUserWin=null // 最近聚焦的非 AI 窗口(主窗口聊天等),AI 误激活时归还焦点
app.on('browser-window-focus',(_e,w)=>{
 const isAi=[...browserWindows.values()].some(b=>b.owner==='ai'&&(b.win===w||b.floatWin===w))
 if(!isAi&&w&&!w.isDestroyed())lastUserWin=w
})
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
function memberLabel(m){
 const list=[...members.values()].filter(x=>!x.hidden)
 const i=list.findIndex(x=>x.id===m.id)
 const def='成员'+String.fromCharCode(65+(i<0?list.length:i))
 return (!m.alias||m.alias==='主 Muse'||m.alias==='待登录账号'||/^成员\s*[A-Z]$/.test(m.alias))?def:m.alias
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
   entry.win.webContents.send('browser-state',state)
}
function sendTabs(entry,force=false){
 const payload={activeTabId:entry.activeTabId,tabs:entry.tabs.map(t=>({
   id:t.id,title:t.title||'新建网页',url:t.hasPage&&!t.view.webContents.isDestroyed()?t.view.webContents.getURL():'',
   member:memberLabel(t.member),color:memberColor(t.member),
   favicon:t.favicon||'',loading:!!t.loading}))}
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
   zoom:Math.round(wc.getZoomFactor()*100),member:memberLabel(tab.member),
   avatar:tab.member.snapshot?.avatarKind==='muse-blob-v2'?(tab.member.avatar||null):null,
   favorite:url?browserStore.isFavorite(tab.member.id,url):false,
   favorites:browserStore.favorites(tab.member.id),
   canBack:nav?nav.canGoBack():false,canForward:nav?nav.canGoForward():false}
 const sig=JSON.stringify(payload)
 if(sig!==entry._activeSig){entry._activeSig=sig;sendTo(entry,payload)}
 if(!entry.win.isDestroyed())
   entry.win.setTitle((tab.hasPage?(tab.title||'网页'):'新建网页')+' · '+memberLabel(tab.member))
}
function fitBrowser(entry){
 if(!entry||!entry.win||entry.win.isDestroyed())return
 if(entry.floatWin&&!entry.floatWin.isDestroyed()){
   const [w,h]=entry.floatWin.getContentSize()
   const inset=entry.session?4:0
   const webBounds={x:inset,y:inset,width:Math.max(0,w-inset*2),height:Math.max(0,h-inset*2)}
   for(const t of entry.tabs){
     if(t.view.webContents.isDestroyed())continue
     const active=t.id===entry.activeTabId
     t.view.setVisible(active&&t.hasPage&&!t.error)
     try{t.view.setBorderRadius(10)}catch{}t.view.setBounds(webBounds) // 全部标签保持布局,用户切走时 AI 继续操作
   }
   fitAiViews(entry,webBounds,w,h)
   return
 }
 const [w,h]=entry.win.getContentSize()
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
}
function navigateTab(tab,u,focus=true){
 const entry=tab.entry,wc=tab.view.webContents
 if(!u||!/^https?:\/\//i.test(u)){sendTo(entry,{invalid:true});return false}
 tab.hasPage=true;tab.error=false;tab.target=u
 if(tab.id===entry.activeTabId){fitBrowser(entry);sendActive(entry)}
 wc.loadURL(u).catch(()=>{})
 if(focus&&!aiLocked(entry)&&tab.id===entry.activeTabId&&!entry.win.isDestroyed())wc.focus()
 return true
}
function activateTab(entry,tabId,focus=true){
 const tab=entry.tabs.find(t=>t.id===tabId)
 if(!tab)return false
 if(panel&&panel.owner===entry&&panel.memberId!==tab.member.id)hidePanel()
 entry.activeTabId=tabId
 fitBrowser(entry);sendTabs(entry);sendActive(entry)
 if(focus&&!entry.win.isDestroyed()){
   if(aiLocked(entry)){
     // 用户手动切标签:焦点留外壳层键盘不进网页;层级由用户点击自然决定,不主动置顶
     if(entry.win.isFocused())entry.win.webContents.focus()
   }else if(tab.hasPage&&!tab.error)tab.view.webContents.focus()
   else entry.win.webContents.focus()
 }
 return true
}
function closeTab(entry,tabId){
 const i=entry.tabs.findIndex(t=>t.id===tabId)
 if(i<0)return false
 const [tab]=entry.tabs.splice(i,1)
 const url=tab.hasPage?tab.view.webContents.getURL():''
 if(/^https?:\/\//i.test(url)){
   closedTabs.push({memberId:tab.member.id,url,title:tab.title})
   if(closedTabs.length>20)closedTabs.shift()
 }
 try{entry.win.contentView.removeChildView(tab.view)}catch{}
 try{entry.floatWin?.contentView.removeChildView(tab.view)}catch{}
 try{if(!tab.view.webContents.isDestroyed())tab.view.webContents.close()}catch{}
 if(!entry.tabs.length){if(!entry.win.isDestroyed())entry.win.close();return true}
 if(entry.activeTabId===tabId){
   const next=entry.tabs[Math.max(0,i-1)]
   entry.activeTabId=next.id
   activateTab(entry,next.id)
 }else{fitBrowser(entry);sendTabs(entry)}
 return true
}
function detachTab(entry,tabId){
 if(entry.tabs.length<2)return false
 if(entry.mode==='float')setWindowMode(entry,'front',{})
 const i=entry.tabs.findIndex(t=>t.id===tabId)
 if(i<0)return false
 const [tab]=entry.tabs.splice(i,1)
 try{entry.win.contentView.removeChildView(tab.view)}catch{}
 const target=createBrowserWindow({owner:entry.owner,aiMemberId:entry.aiMemberId})
 tab.entry=target
 target.tabs.push(tab)
 target.win.contentView.addChildView(tab.view)
 if(entry.activeTabId===tabId&&entry.tabs.length){
   entry.activeTabId=entry.tabs[Math.max(0,i-1)].id
 }
 fitBrowser(entry);sendTabs(entry);sendActive(entry)
 target.activeTabId=tab.id
 fitBrowser(target);sendTabs(target);sendActive(target)
 if(aiLocked(entry)||aiLocked(target))target.win.showInactive()
 else{target.win.show();target.win.focus();if(tab.hasPage)tab.view.webContents.focus()}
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
  else if(k.control&&Object.hasOwn(zoomKeys,code))done(()=>{sendTo(entry,{zoom:zoom(wc,zoomKeys[code])})})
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
 const view=new WebContentsView({webPreferences:{...prefs(m.partition),preload:path.join(__dirname,'observe.cjs')}})
 const tab={id:randomUUID(),entry,member:m,view,hasPage:!!url,error:false,target:url||'',title:'新建网页',favicon:'',loading:false}
 entry.tabs.push(tab)
 ;(entry.floatWin&&!entry.floatWin.isDestroyed()?entry.floatWin:entry.win).contentView.addChildView(view)
 raiseAiViews(entry)
 const wc=view.webContents
 wc.setWindowOpenHandler(({url:u,disposition})=>{
   if(/^(blob:|data:)/i.test(u||'')){try{wc.downloadURL(u)}catch{};return {action:'deny'}}
   if(/^https?:\/\//i.test(u||'')){
     // 页面脚本弹窗/后台标签不抢焦点,避免乱跳;用户点 target=_blank 才激活
     const now=Date.now()
     if(tab._lastPopupUrl===u&&now-(tab._lastPopupAt||0)<2000)return {action:'deny'}
     tab._lastPopupUrl=u;tab._lastPopupAt=now
     // 会话锁定期间弹窗强制后台:不激活、不聚焦(foreground-tab 也不例外),免得抢用户焦点/切走 AI 标签
     createTab(tab.entry,tab.member,u,{activate:disposition==='foreground-tab'&&!aiLocked(tab.entry),focus:!aiLocked(tab.entry)})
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
   if(/^https?:\/\//i.test(u))browserStore.record(tab.member.id,u,tab.title!=='新建网页'?tab.title:'')
   sendTabs(tab.entry)
   if(tab.id===tab.entry.activeTabId)sendActive(tab.entry)
   pushPanel()
 }
 wc.on('did-navigate',navigated)
 wc.on('did-navigate-in-page',navigated)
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
 const wantFocus=opts.focus!==false&&!aiLocked(entry)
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
function effectiveMuted(entry){
 if(entry.userMuted!=null)return entry.userMuted
 return entry.mode!=='front'||(entry.session&&!entry.paused)
}
function applyMute(entry){
 const muted=effectiveMuted(entry)
 for(const t of entry?.tabs||[])try{if(t.view?.webContents&&!t.view.webContents.isDestroyed())t.view.webContents.setAudioMuted(muted)}catch{}
}
// AI 悬浮层分离三件,互不占布局:
//  lockView   透明锁定层,只盖网页区域,挡用户鼠标(AI 合成事件直达页面不受影响)
//  capsuleView 独立透明胶囊,悬浮叠网页底部居中,不裁切、不挤压网页
//  floatTopView 悬浮窗顶部条(拖动+悬停最大化),只占顶部 44px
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
 '#maxBtn{position:fixed;top:8px;left:50%;transform:translateX(-50%) translateY(-4px);height:34px;'+
 'padding:0 16px;border:1.5px solid #0568dd;border-radius:99px;-webkit-app-region:no-drag;'+
 'background:#fff;color:#0568dd;font-size:13.5px;font-weight:600;cursor:pointer;'+
 'display:flex;align-items:center;gap:7px;box-shadow:0 6px 20px rgba(5,104,221,.22);'+
 'opacity:0;pointer-events:none;transition:opacity .16s ease-out,transform .16s ease-out}'+
 'body:hover #maxBtn{opacity:1;pointer-events:auto;transform:translateX(-50%) translateY(0)}'+
 '</style><div id=drag></div>'+
 '<button id=maxBtn title="恢复窗口" aria-label="恢复窗口">'+
 '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M16 8V6.5A2.5 2.5 0 0 0 13.5 4H6.5A2.5 2.5 0 0 0 4 6.5v7A2.5 2.5 0 0 0 6.5 16H8"/></svg>'+
 '<span>恢复窗口</span></button>'+
 '<script>document.getElementById("maxBtn").onclick=()=>browser.overlay({op:"floatRestore"});</'+'script>'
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
 entry.capsuleView.setVisible(!!entry.session)
 if(entry.session)entry.capsuleView.setBounds({x:Math.round((w-capW)/2),y:Math.max(0,h-capH-4),width:capW,height:capH})
 const floating=entry.mode==='float'
 entry.floatTopView.setVisible(floating)
 if(floating)entry.floatTopView.setBounds({x:0,y:0,width:w,height:44})
 pushAiViews(entry)
}
function pushAiViews(entry){
 try{
  if(!entry||entry.win?.isDestroyed?.())return
  const st={mode:entry.mode,session:!!entry.session,paused:!!entry.paused}
  const cv=entry.capsuleView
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
 for(const w of [entry.win,entry.floatWin]){
   if(!w||w.isDestroyed())continue
   try{w.setFocusable(!entry._focusGuard)}catch{}
 }
 // 锁定且窗口正被用户看着时键盘焦点收回外壳层,打字不进 AI 网页;未聚焦时不做任何激活
 if(aiLocked(entry)&&entry.mode==='front'&&entry.win&&!entry.win.isDestroyed()&&entry.win.isFocused())
   try{entry.win.webContents?.focus()}catch{}
}
function aiUi(entry){
 try{
  if(!entry||entry.win?.isDestroyed?.())return
  applyFocusIsolation(entry);applyMute(entry)
  sendTo(entry,{operating:!!entry.session,paused:entry.paused,windowMode:entry.mode,owner:entry.owner,
    locked:aiLocked(entry),maximized:!entry.win.isDestroyed()&&entry.win.isMaximized()})
  pushAiViews(entry);fitBrowser(entry)
 }catch(e){logCrash('aiUi',e)}
}
function startSession(entry){
 clearTimeout(entry.sessionTimer);entry.sessionTimer=null
 if(!entry.session){entry.session=true;entry.userMuted=null}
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
 if(mode===entry.mode&&mode==='front'){
   if(manual){if(bw.isMinimized())bw.restore();bw.show();bw.focus()}
   else if(manual&&!bw.isMinimized()&&!bw.isVisible())bw.showInactive()
   return true
 }
 if(mode==='float'){
   if(entry.floatWin&&!entry.floatWin.isDestroyed())return true
   const wasMinimized=bw.isMinimized()
   if(!wasMinimized)entry.savedBounds=bw.getNormalBounds()
   const area=screen.getDisplayMatching(bw.getBounds()).workArea
   const fb=entry.floatBounds||{width:520,height:380}
   const fw=Math.max(360,Math.min(fb.width,area.width)),fh=Math.max(280,Math.min(fb.height,area.height))
   const fx=Number.isFinite(fb.x)?Math.max(area.x,Math.min(fb.x,area.x+area.width-fw)):area.x+area.width-fw-24
   const fy=Number.isFinite(fb.y)?Math.max(area.y,Math.min(fb.y,area.y+area.height-fh)):area.y+area.height-fh-24
   const fw2=new BrowserWindow({x:fx,y:fy,width:fw,height:fh,show:false,frame:false,transparent:true,
     alwaysOnTop:true,skipTaskbar:false,resizable:true,minWidth:360,minHeight:280,
     title:'AI 悬浮窗',icon:path.join(__dirname,'assets','app.ico'),autoHideMenuBar:true,
     webPreferences:{...safe,partition:'local-shell'}})
   fw2.removeMenu()
   // 悬浮窗底图层只画边框环一圈,网页内缩露出;胶囊/锁定/顶部条是独立视图叠在网页上
   fw2.webContents.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(floatRingHtml)).catch(()=>{})
   fw2.webContents.on('did-finish-load',()=>pushAiViews(entry))
   entry.floatWin=fw2;entry.mode='float'
   for(const t of entry.tabs){
     try{bw.contentView.removeChildView(t.view)}catch{}
     try{fw2.contentView.addChildView(t.view)}catch{}
   }
   ensureAiViews(entry);raiseAiViews(entry)
   fw2.on('resize',()=>{entry.floatBounds=fw2.getNormalBounds();fitBrowser(entry)})
   fw2.on('move',()=>{entry.floatBounds=fw2.getNormalBounds()})
   fw2.on('close',e=>{if(!entry._closingFloat){e.preventDefault();setWindowMode(entry,'front',{manual:true})}})
   // 主窗口隐藏(最小化状态保持最小化,不拉回);锁定期间悬浮窗同样不可聚焦,不抢用户焦点
   if(!wasMinimized)bw.hide()
   if(manual){fw2.show();fw2.focus()}else fw2.showInactive()
 }else{
   const fw2=entry.floatWin
   entry.mode='front';entry.floatWin=null
   if(fw2&&!fw2.isDestroyed()){
     entry.floatBounds=fw2.getNormalBounds()
     for(const t of entry.tabs){
       try{fw2.contentView.removeChildView(t.view)}catch{}
       try{bw.contentView.addChildView(t.view)}catch{}
     }
     for(const v of [entry.lockView,entry.capsuleView,entry.floatTopView])
       if(v)try{fw2.contentView.removeChildView(v)}catch{}
     entry._closingFloat=true;fw2.close();entry._closingFloat=false
   }
   bw.setAlwaysOnTop(false);bw.setSkipTaskbar(false);bw.setMinimumSize(640,480)
   if(manual){if(bw.isMinimized())bw.restore();bw.show();bw.focus()}
   else if(!bw.isMinimized()&&!bw.isVisible())bw.showInactive()
 }
 applyMute(entry);aiUi(entry)
 return true
}
ipcMain.on('ai-takeover',(e,kind)=>{
 const found=findTabByWc(e.sender)
 if(!found)return
 if(kind==='takeover')setPaused(found.entry,true)
 else if(kind==='return')setPaused(found.entry,false)
})
function createBrowserWindow(opts={}){
 const saved=ui.browser||{}
 let bounds=clampBrowserBounds(saved)
 if(browserWindows.size){
   const off=28*Math.min(browserWindows.size,6)
   bounds=clampBrowserBounds({...bounds,x:bounds.x+off,y:bounds.y+off})
 }
 // 不用原生 titleBarOverlay:它不透明盖住外壳 AI 边框右上角;窗口按钮自绘在外壳层
 const bw=new BrowserWindow({...bounds,show:false,skipTaskbar:false,focusable:opts.owner!=='ai',minWidth:640,minHeight:480,title:'新建网页',
   titleBarStyle:'hidden',
   icon:path.join(__dirname,'assets','app.ico'),autoHideMenuBar:true,
   webPreferences:{...safe,partition:'local-shell',preload:path.join(__dirname,'browser-preload.cjs')}})
 bw.removeMenu()
 const entry={win:bw,owner:opts.owner==='ai'?'ai':'user',aiMemberId:opts.aiMemberId||null,tabs:[],activeTabId:null,findOpen:false,chromeH:88,mode:'front',paused:false,operating:0,session:false,sessionTimer:null,floatWin:null,lockView:null,capsuleView:null,floatTopView:null,savedBounds:null,floatBounds:null,userMuted:null}
 entry.send=state=>sendTo(entry,state)
 entry.fit=()=>fitBrowser(entry)
 entry.activateTab=tabId=>activateTab(entry,tabId)
 entry.closeTab=tabId=>closeTab(entry,tabId)
 entry.navigateTab=(tab,u,focus)=>navigateTab(tab,u,focus)
 entry.setMode=(mode,opts)=>setWindowMode(entry,mode,opts)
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
 bw.on('focus',()=>{
   // 打开/指令期间被系统激活 = 误抢,立即归还用户原窗口;空闲时用户点击/Alt+Tab 激活不干预
   if(entry.owner==='ai'&&(entry.operating>0||entry._opening)&&lastUserWin&&!lastUserWin.isDestroyed()&&lastUserWin!==bw)
     lastUserWin.focus()
 })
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
 if(saved.maximized)bw.maximize()
 warmupPanel(bw)
 return entry
}
function openBrowser(m,url,opts={}){
 if(closing||!m||m.hidden)return null
 const auto=!!opts.automation
 let entry=null,isNew=false
 if(!opts.newWindow){
   const list=[...browserWindows.values()].filter(b=>!b.win.isDestroyed())
   // 所有权隔离:AI 只复用自己的 AI 窗口(按成员),用户只复用用户窗口;登录态同成员分区共享
   entry=auto
     ?list.filter(b=>b.owner==='ai'&&b.aiMemberId===m.id).at(-1)||null
     :list.filter(b=>b.owner!=='ai').at(-1)||null
 }
 if(!entry){entry=createBrowserWindow(auto?{owner:'ai',aiMemberId:m.id}:{});isNew=true}
 // AI 打开期间临时不可激活,防新窗口/新标签抢主窗口聊天焦点;打开完恢复可聚焦
 const guard=auto&&!entry.win.isFocused()
 if(auto)entry._opening=true
 if(guard)try{entry.win.setFocusable(false)}catch{}
 const tab=createTab(entry,m,url&&/^https?:\/\//i.test(url)?url:undefined,{focus:!auto&&!aiLocked(entry)})
 if(opts.mode)setWindowMode(entry,opts.mode,{show:isNew})
 else if(auto||aiLocked(entry)){
   // AI 打开不抢焦点不置顶,最小化保持;新窗口仅 showInactive 待在原层级
   if(isNew&&!entry.win.isVisible())entry.win.showInactive()
 }else{
   if(entry.win.isMinimized())entry.win.restore()
   entry.win.show();entry.win.focus()
 }
 applyMute(entry)
 if(guard)try{entry.win.setFocusable(true)}catch{}
 if(auto)setTimeout(()=>{entry._opening=false},4000)
 return {entry,tab}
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
 const url=tab.hasPage?tab.view.webContents.getURL():''
 popup(entry.win,entry.win.webContents,[
   {label:'分离为独立窗口',enabled:entry.tabs.length>1,click:()=>detachTab(entry,tabId)},
   {label:'复制链接',enabled:/^https?:\/\//i.test(url),click:()=>clipboard.writeText(url)},
   {label:'重新加载',enabled:tab.hasPage,click:()=>tab.view.webContents.reload()},
   {type:'separator'},
   {label:'新建标签页',accelerator:'CmdOrCtrl+T',click:()=>userNewTab(entry,tab.member)},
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
 const {response}=await dialog.showMessageBox(entry.win,{
   type:'question',title:'清除浏览数据',
   message:'清除「'+memberLabel(m)+'」的浏览数据？',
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
   {label:'放大',accelerator:'CmdOrCtrl+=',click:()=>sendTo(entry,{zoom:zoom(wc,.1)})},
   {label:'缩小',accelerator:'CmdOrCtrl+-',click:()=>sendTo(entry,{zoom:zoom(wc,-.1)})},
   {label:'恢复缩放',accelerator:'CmdOrCtrl+0',click:()=>sendTo(entry,{zoom:zoom(wc,0)})},
   {label:'在页面中查找',accelerator:'CmdOrCtrl+F',click:()=>{entry.win.webContents.focus();sendTo(entry,{focusFind:true})}},
   {type:'separator'},
   {label:browserStore.isFavorite(tab.member.id,url)?'取消收藏此页':'收藏此页',accelerator:'CmdOrCtrl+D',enabled:/^https?:\/\//i.test(url),click:()=>toggleFavorite(entry)},
   {label:effectiveMuted(entry)?'开启声音':'网页静音',click:()=>{entry.userMuted=!effectiveMuted(entry);applyMute(entry)}},
   {label:'历史记录',accelerator:'CmdOrCtrl+H',click:()=>showPanel(entry,'history')},
   {label:'下载',accelerator:'CmdOrCtrl+J',click:()=>showPanel(entry,'downloads')},
   {type:'separator'},
   {label:'在系统浏览器中打开',enabled:/^https?:\/\//i.test(url),click:()=>shell.openExternal(url)},
   {label:'复制链接',enabled:/^https?:\/\//i.test(url),click:()=>clipboard.writeText(url)},
   {type:'separator'},
   {label:'下载与保存位置',click:()=>{if(win&&!win.isDestroyed()){win.show();win.focus();notify('',{focus:'downloads'})}}},
   {label:'清除浏览数据…',click:()=>clearBrowsingData(entry)}
 ])
}
// ===== 历史/收藏/下载面板:预热复用单窗口,点外/Esc 收起 =====
let panel=null
function ensurePanel(owner){
 if(panel&&!panel.win.isDestroyed())return panel
 const win2=new BrowserWindow({parent:owner&&!owner.isDestroyed()?owner:undefined,frame:false,transparent:true,show:false,
  resizable:false,skipTaskbar:true,hasShadow:false,width:404,height:560,
  webPreferences:{...safe,backgroundThrottling:false,partition:'local-panel',preload:path.join(__dirname,'panel-preload.cjs')}})
 const entry={win:win2,ready:false,owner:null,kind:'history',memberId:null,lastHideAt:0,lastKind:'',lastOwner:null}
 panel=entry
 const wc=win2.webContents
 wc.setWindowOpenHandler(()=>({action:'deny'}))
 wc.on('will-navigate',e=>e.preventDefault())
 win2.on('blur',()=>{if(panel===entry&&win2.isVisible())hidePanel()})
 win2.once('closed',()=>{if(panel===entry)panel=null})
 wc.once('render-process-gone',()=>{if(panel===entry)panel=null;if(!win2.isDestroyed())win2.destroy()})
 win2.loadURL(panelUrl).then(()=>{
   entry.ready=true
   if(entry.owner&&win2.isVisible())pushPanel()
 }).catch(()=>{if(panel===entry)panel=null;if(!win2.isDestroyed())win2.destroy()})
 return entry
}
function warmupPanel(owner){try{ensurePanel(owner)}catch{}}
function panelState(){
 const entry=panel.owner,tab=entry&&activeTabOf(entry)
 if(!tab)return null
 const m=tab.member
 const withFav=items=>items.map(x=>{
   let favicon=''
   try{favicon=faviconCache.get(new URL(x.url).origin)||''}catch{}
   return {...x,favicon}
 })
 let items=[]
 if(panel.kind==='history')items=withFav(browserStore.history(m.id))
 else if(panel.kind==='favorites')items=withFav(browserStore.favorites(m.id))
 else items=downloads.state().items.filter(x=>!x.memberId||x.memberId===m.id)
 const url=tab.hasPage?tab.view.webContents.getURL():''
 return {kind:panel.kind,member:memberLabel(m),color:memberColor(m),items,
   currentUrl:/^https?:\/\//i.test(url)?url:'',currentFaved:browserStore.isFavorite(m.id,url)}
}
function pushPanel(){
 if(!panel||panel.win.isDestroyed()||!panel.ready)return
 if(!panel.win.isVisible()&&!panel._awaitPaint)return
 const tab=panel.owner&&activeTabOf(panel.owner)
 if(!tab||tab.member.id!==panel.memberId)return hidePanel()
 const state=panelState()
 if(state)panel.win.webContents.send('panel-state',state)
}
function hidePanel(){
 if(!panel||panel.win.isDestroyed())return
 panel.lastHideAt=Date.now();panel.lastKind=panel.kind;panel.lastOwner=panel.owner
 panel._awaitPaint=null;clearTimeout(panel._paintTimer)
 if(panel.win.isVisible())panel.win.hide()
}
function showPanel(entry,kind){
 const p=ensurePanel(entry.win)
 if(p.win.isVisible()&&p.owner===entry&&p.kind===kind)return hidePanel()
 // 点工具栏按钮时面板先因失焦收起,随后的 click 不应立刻重开(当作收起)。
 if(Date.now()-p.lastHideAt<300&&p.lastKind===kind&&p.lastOwner===entry)return
 const tab=activeTabOf(entry)
 if(!tab)return
 p.owner=entry;p.kind=kind;p.memberId=tab.member.id
 const b=entry.win.getBounds()
 const area=screen.getDisplayMatching(b).workArea
 const width=Math.min(404,area.width-16)
 const height=Math.min(560,Math.max(320,area.height-120))
 const clamp=(v,start,end)=>Math.max(start,Math.min(v,end))
 const x=clamp(b.x+b.width-width-14,area.x+8,area.x+area.width-width-8)
 const y=clamp(b.y+(entry.chromeH||88)+8,area.y+8,area.y+area.height-height-8)
 const wasVisible=p.win.isVisible()
 try{
   if(p.win.getParentWindow()!==entry.win)p.win.setParentWindow(entry.win)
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
 if(!entry||entry.win.isDestroyed())return false
 if(d.op==='ready'){panel.ready=true;pushPanel();return true}
 if(d.op==='painted'){
   if(panel._awaitPaint&&d.token===panel._awaitPaint){
     panel._awaitPaint=null;clearTimeout(panel._paintTimer)
     if(!panel.win.isDestroyed()){panel.win.show();panel.win.focus()}
   }
   return true
 }
 if(d.op==='close'){hidePanel();if(tab&&tab.hasPage&&!aiLocked(entry))tab.view.webContents.focus();return true}
 if(!tab)return false
 const m=tab.member
 switch(d.op){
  case 'open':
   if(/^https?:\/\//i.test(d.url||'')){hidePanel();navigateTab(tab,d.url)}
   return true
  case 'remove':
   if(panel.kind==='history')browserStore.removeHistory(m.id,String(d.url))
   else if(panel.kind==='favorites'){browserStore.removeFavorite(m.id,String(d.url));sendActive(entry)}
   pushPanel();return true
  case 'clear':
   if(panel.kind==='history')browserStore.clearHistory(m.id)
   else if(panel.kind==='downloads')await downloads.command({op:'clearDownloads',memberId:m.id},entry.win)
   pushPanel();return true
  case 'favoriteCurrent':toggleFavorite(entry);pushPanel();return true
  case 'openFolder':
   try{await downloads.command({op:'openDownloads'},entry.win)}catch{}
   return true
  case 'pause':await downloads.command({op:'pauseDownload',id:d.id},entry.win).catch(()=>{});pushPanel();return true
  case 'cancel':await downloads.command({op:'cancelDownload',id:d.id},entry.win).catch(()=>{});pushPanel();return true
  case 'reveal':await downloads.command({op:'reveal',id:d.id},entry.win).catch(()=>{});return true
  case 'openFile':await downloads.command({op:'openFile',id:d.id},entry.win).catch(()=>{});return true
  case 'removeDownload':await downloads.command({op:'removeDownload',id:d.id},entry.win).catch(()=>{});pushPanel();return true
  default:return false
 }
})
const validOrigin=(e,origin)=>{
  try{return new URL(e.senderFrame?.url||e.sender.getURL()).origin===origin&&/^https?:\/\//.test(origin)}catch{return false}
}
ipcMain.handle('site-credential-offer',(e,origin)=>{
  const found=findTabByWc(e.sender)
  if(!found||!validOrigin(e,origin))return null
  try{return {accounts:vault.siteAccounts(found.tab.member.id,origin).map(c=>c.login)}}catch{return null}
})
ipcMain.handle('site-credential-fill',(e,origin,login)=>{
  const found=findTabByWc(e.sender)
  if(!found||!validOrigin(e,origin))return null
  try{
    const c=vault.siteGet(found.tab.member.id,origin,typeof login==='string'?login:undefined)
    return c?{login:c.login,password:c.password}:null
  }catch{return null}
})
ipcMain.on('site-credential-captured',async(e,d)=>{
  try{fs.appendFileSync(path.join(home,'automation-log.jsonl'),JSON.stringify({at:new Date().toISOString(),action:'site-capture',origin:d?.origin,hasLogin:!!d?.login})+'\n')}catch{}
  const found=findTabByWc(e.sender)
  if(!found||!validOrigin(e,d?.origin))return
  const m=found.tab.member,origin=d.origin
  let existing=null
  try{
    if(vault.siteNever(m.id,origin))return
    existing=vault.siteGet(m.id,origin,d.login)
  }catch(err){try{fs.appendFileSync(path.join(home,'automation-log.jsonl'),JSON.stringify({at:new Date().toISOString(),action:'site-load-error',error:String(err?.message||err),encryption:vault.safe.isEncryptionAvailable()})+'\n')}catch{};return}
  if(existing&&existing.login===d.login&&existing.password===d.password)return
  const host=new URL(origin).host
  const {response}=test&&process.env.LAB_DIALOG_RESPONSE!==undefined?{response:Number(process.env.LAB_DIALOG_RESPONSE)}:await dialog.showMessageBox(found.entry.win,{
    type:'question',title:'保存密码',
    message:(existing?'更新':'保存')+' '+host+' 的账号密码到「'+memberLabel(m)+'」？',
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
     if(d.op==='takeover'){setPaused(entry,true);return true}
     if(d.op==='returnControl'){setPaused(entry,false);return true}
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
  case 'zoom':if(![-.1,0,.1].includes(d.delta))return false;sendTo(entry,{zoom:zoom(wc,d.delta)});return true
  case 'newTab':case 'new':userNewTab(entry,tab.member);return true
  case 'closeTab':return closeTab(entry,d.tabId||tab.id)
  case 'activateTab':return activateTab(entry,d.tabId)
  case 'tabMenu':tabMenu(entry,d.tabId);return true
  case 'menu':browserMenu(entry);return true
  case 'panel':showPanel(entry,['history','favorites','downloads'].includes(d.kind)?d.kind:'history');return true
  case 'setMode':return setWindowMode(entry,d.mode,{manual:true})
  // 自绘窗口按钮:锁定期间也可点(最小化/最大化/关闭不受锁定影响)
  case 'winMin':entry.win.minimize();return true
  case 'winMax':if(entry.win.isMaximized())entry.win.unmaximize();else entry.win.maximize();return entry.win.isMaximized()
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
     if(entry.owner!=='ai'||entry.aiMemberId!==m.id)continue
     const tab=entry.tabs.find(t=>t.id===d.tabId)
     if(tab)return tab.member===m?{entry,tab}:null
   }
   return null
 }
 const mine=[]
 for(const entry of browserWindows.values()){
   if(entry.owner!=='ai'||entry.aiMemberId!==m.id)continue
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
   if(entry.owner!=='ai'||entry.aiMemberId!==m.id)continue
   for(const tab of entry.tabs)if(tab.member===m&&!tab.view.webContents.isDestroyed())
     out.push({tabId:tab.id,member:m.code,label:memberLabel(m),url:tab.view.webContents.getURL(),
       title:tab.title,active:entry.activeTabId===tab.id,owner:'ai'})
 }
 return out
}
const colors=()=>nativeTheme.shouldUseDarkColors?{color:'#17171a',symbolColor:'#eef0fa'}:{color:'#fcfcfc',symbolColor:'#33374b'}
app.on('second-instance',()=>{if(win&&!win.isDestroyed()){win.restore();win.focus()}})
app.whenReady().then(async()=>{
 let downloadsBase
 try{downloadsBase=app.getPath('downloads')}catch{downloadsBase=path.join(home,'Downloads');fs.mkdirSync(downloadsBase,{recursive:true})}
 downloads=new Downloads(home,downloadsBase,{dialog,shell},updateDownloads)
 installDownloads((event,item,wc)=>{
   const host=findTabByWc(wc)
   if(closing||!host&&!sources.has(wc.id))return event.preventDefault()
   downloads.start(event,item,host?.entry.win||win,host?.tab.member.id||null)
 })
 vault=new Vault(home,safeStorage)
 db=new Accounts(home)
 for(const m of db.list())members.set(m.id,m)
 const automation=startAutomation({home,
   getMember:key=>[...members.values()].find(m=>!m.hidden&&(m.id===key||m.code===key||m.alias===key))||null,
   resolveTab:(m,d)=>resolveAutomationTab(m,d),
   listTabs:m=>listAutomationTabs(m),
   openEntry:(m,url,opts)=>openBrowser(m,url&&/^https?:\/\//i.test(url)?url:undefined,{...(opts||{}),automation:true}),
   prepareAutomation:(entry,tab,d)=>{
     if(d.mode||d.windowMode)setWindowMode(entry,d.mode||d.windowMode,{})
     entry.operating++
     // 焦点护栏:AI 窗口未被用户聚焦时,指令期间临时不可激活,合成输入不夺主窗口聊天焦点;
     // 指令结束立即恢复可聚焦,用户点击置顶/Alt+Tab 正常。用户正看着 AI 窗口则不设护栏。
     if(entry.operating===1){
       const host=entry.floatWin&&!entry.floatWin.isDestroyed()?entry.floatWin:entry.win
       entry._focusGuard=!host.isFocused()
       if(entry._focusGuard)for(const w of [entry.win,entry.floatWin])
         if(w&&!w.isDestroyed())try{w.setFocusable(false)}catch{}
     }
     startSession(entry)
   },
   finishAutomation:entry=>{
     entry.operating=Math.max(0,entry.operating-1)
     if(entry.operating===0){
       entry._focusGuard=false
       for(const w of [entry.win,entry.floatWin])
         if(w&&!w.isDestroyed())try{w.setFocusable(true)}catch{}
       scheduleSessionEnd(entry)
     }
     aiUi(entry)
   },
   startSession:entry=>startSession(entry),
   endSession:entry=>endSession(entry),
   isPaused:entry=>!!entry.paused,
   setMode:(entry,mode)=>setWindowMode(entry,mode,{}),
   log:entry=>{try{fs.appendFileSync(path.join(home,'automation-log.jsonl'),JSON.stringify({at:new Date().toISOString(),...entry})+'\n')}catch{}}
 })
 relay=new RelayClient(home,safeStorage,{execute:automation.execute,
   controllerFile:path.join(app.getPath('home'),'.collab-relay','controller.json'),
   log:entry=>{try{fs.appendFileSync(path.join(home,'automation-log.jsonl'),JSON.stringify({at:new Date().toISOString(),...entry})+'\n')}catch{}}})
 relay.start()
 const wb=ui.window&&[ui.window.x,ui.window.y,ui.window.width,ui.window.height].every(Number.isFinite)
   ?{x:Math.round(ui.window.x),y:Math.round(ui.window.y),width:Math.max(580,Math.round(ui.window.width)),height:Math.max(530,Math.round(ui.window.height))}:{}
 win=new BrowserWindow({width:1360,height:900,...wb,minWidth:580,minHeight:530,titleBarStyle:'hidden',titleBarOverlay:{height:42,...colors()},title:'Muse 协作工作台',icon:path.join(__dirname,'assets','app.ico'),
    webPreferences:{...safe,partition:'local-shell',preload:path.join(__dirname,'preload.cjs')}})
 if(ui.window?.maximized)win.maximize()
 nativeTheme.on('updated',()=>{
   if(closing)return
   if(win&&!win.isDestroyed())win.setTitleBarOverlay(colors())
   for(const b of browserWindows.values())if(!b.win.isDestroyed())fitBrowser(b)
 })
 win.removeMenu()
 warmupMenu(win)
 win.on('resize',()=>{fit();captureUi();saveUi()})
 win.on('move',()=>{captureUi();saveUi()})
 win.on('maximize',()=>{captureUi();saveUi()})
 win.on('unmaximize',()=>{captureUi();saveUi()})
 captureUi();saveUi()
 win.webContents.on('before-input-event',shortcut)
 attachContextMenu(win.webContents)
 win.on('close',e=>{
   if(!closing&&downloads.state().items.some(r=>r.active)){
     if(dialog.showMessageBoxSync(win,{type:'question',message:'仍有文件正在下载，退出将中断下载。',buttons:['继续下载','退出'],defaultId:0,cancelId:0})!==1){e.preventDefault();return}
   }
   captureUi();saveUi(true);closing=true;runner.stop();alerts.clear()
 })
 win.webContents.setWindowOpenHandler(()=>({action:'deny'}))
 win.webContents.on('will-navigate',e=>e.preventDefault())
 win.on('closed',()=>{for(const id of [...views.keys()])closeView(id);try{db.close()}catch{};app.quit()})
 ipcMain.handle('desk',async(e,d)=>{
   if(closing||!win||win.isDestroyed()||win.webContents.isDestroyed()||e.sender!==win.webContents||e.senderFrame!==win.webContents.mainFrame||e.senderFrame.url!==url)throw Error()
   try{return await handle(d)}catch{return {error:true}}
 })
 await win.loadURL(url)
 notify('',{appVersion:app.getVersion()})
 if(!test){setTimeout(schedule,3000);setInterval(schedule,60000)}
}).catch(()=>{dialog.showErrorBox('协作工作台','启动失败。请检查账号库和本地环境，原始数据已保留。');app.quit()})
app.on('before-quit',()=>{captureUi();saveUi(true)})
app.on('window-all-closed',()=>app.quit())
