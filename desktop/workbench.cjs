const {app,Notification,BrowserWindow,WebContentsView,ipcMain,dialog,Menu,clipboard,shell}=require('electron')
const {nativeTheme,safeStorage}=require('electron')
const {Vault,credentials}=require('./vault.cjs')
const {signIn}=require('./signin.cjs')
const fs=require('node:fs'),path=require('node:path')
const {pathToFileURL}=require('node:url')
const test=process.argv.includes('--ui-test')
const home=test?process.env.LAB_HOME:path.join(process.env.LOCALAPPDATA,'MuseCollaborationLab','v1')
if(test && !fs.existsSync(path.join(home,'.isolated-test')))throw Error('Test profile required')
fs.mkdirSync(home,{recursive:true})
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
let db,win,active,activeId=null,closing=false,vault,signing=false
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
const downloadOps=new Set(['downloads','chooseFolder','askDownload','openDownloads','clearDownloads','reveal','pauseDownload','cancelDownload'])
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
 return {...info,video:{...publicVideo,percent:remaining(v)},interval:interval(m),avatar:m.avatar}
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
 if(avatar)q.avatarKind='still'
 update(m,q,avatar||(!changed?m.avatar:null))
},notify)
function request(m,reason){
 if(!m||m.hidden||closing)return
 const job=due(m,Date.now(),reason)
 if(!m.snapshot.avatarKind&&!m.snapshot.avatarFailures&&!runner.ids().includes(m.id))job.identity=true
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
 const host=[...browserWindows.values()].find(b=>b.view.webContents===e.sender)
 const m=host?.member||sources.get(e.sender.id)?.m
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
   items.push({label:'在内部浏览器中打开链接',click:()=>{if(member&&/^https?:\/\//i.test(p.linkURL))openBrowser(member,p.linkURL)}})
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
  const host=[...browserWindows.values()].find(b=>b.view.webContents===wc)
  let owner=host?.win||win
   if(owner&&owner.isDestroyed())owner=undefined
  const menu=Menu.buildFromTemplate(items)
  const opts={window:owner,x:p.x,y:p.y+(owner&&!owner.webContents.isDestroyed()&&wc!==owner.webContents?(host?host.view.getBounds().y:42):0)}
  if(p.frame)opts.frame=p.frame
  if(p.menuSourceType)opts.sourceType=p.menuSourceType
  try{menu.popup(opts)}
  catch(e){
   console.error('context menu popup failed',e)
   try{if(owner)owner.focus();menu.popup({window:owner})}catch(e2){console.error('context menu popup retry failed',e2)}
  }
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
 ui:{opened,activeId:opened.includes(ui.activeId)?ui.activeId:null,mode:!!ui.mode}}
}
async function handle(d){
 if(d.op==='accounts')return model()
 if(d.op==='vault')return vault.state()
 if(d.op==='loginHint'){
   const m=members.get(d.id)
   if(!m||m.hidden)throw Error()
   return m.snapshot.email||vault.loginHint(m.id)
 }
 if(d.op==='permissions')return getPermissions()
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
   Menu.buildFromTemplate([
     {label:'以成员身份新建网页',click:()=>openBrowser(mm)},
     {type:'separator'},
     {label:'打开账号页',click:()=>activateMember(mm.id)}
   ]).popup(win&&!win.isDestroyed()?{window:win}:{})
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
     for(const b of browserWindows.values())if(b.member===m&&!b.win.isDestroyed())b.win.close()
     break
   case 'restore':db.hide(m,false);if(!test)request(m,'timer');break
   case 'rename':db.rename(m,d.alias);break
   case 'video':update(m,{...m.snapshot,video:video(m.snapshot.video,d.action,d.at)});break
   default:throw Error()
 }
 return true
}

// ===== 内部浏览器:每成员独立窗口,共用成员 session partition 继承登录态 =====
const browserWindows=new Map() // shell webContents id -> {win,view,member,findOpen}
const browserUrl=pathToFileURL(path.join(__dirname,'browser.html')).href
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
function openBrowser(m,url){
 if(closing||!m||m.hidden)return null
 const bw=new BrowserWindow({width:1180,height:820,minWidth:640,minHeight:480,title:'新建网页 · '+memberLabel(m),
   icon:path.join(__dirname,'assets','app.ico'),autoHideMenuBar:true,
   webPreferences:{...safe,partition:'local-shell',preload:path.join(__dirname,'browser-preload.cjs')}})
 bw.removeMenu()
 bw.webContents.setWindowOpenHandler(()=>({action:'deny'}))
 bw.webContents.on('will-navigate',e=>e.preventDefault())
 const view=new WebContentsView({webPreferences:{...prefs(m.partition),preload:path.join(__dirname,'observe.cjs')}})
 const entry={win:bw,view,member:m,findOpen:false,hasPage:!!url}
 const shellId=bw.webContents.id
 browserWindows.set(shellId,entry)
 const wc=view.webContents
 const send=state=>{if(!bw.isDestroyed()&&!bw.webContents.isDestroyed())bw.webContents.send('browser-state',state)}
 entry.send=send
 const navState=()=>{
   if(wc.isDestroyed())return
   const nav=wc.navigationHistory
   send({url:wc.getURL()==='about:blank'?'':wc.getURL(),hasPage:entry.hasPage,zoom:Math.round(wc.getZoomFactor()*100),
     canBack:nav?nav.canGoBack():wc.canGoBack(),canForward:nav?nav.canGoForward():wc.canGoForward()})
 }
 const fitBrowser=()=>{
   if(bw.isDestroyed()||wc.isDestroyed())return
   const [w,h]=bw.getContentSize()
   const top=entry.findOpen?106:52
   view.setVisible(entry.hasPage&&!entry.error)
   view.setBounds({x:0,y:top,width:w,height:Math.max(0,h-top)})
 }
 entry.fit=fitBrowser
 entry.navigate=u=>{
   if(!u||!/^https?:\/\//i.test(u)){send({invalid:true});return false}
   entry.hasPage=true;entry.error=false;entry.target=u
   fitBrowser();send({hasPage:true,error:false,url:u})
   wc.loadURL(u).catch(()=>{});wc.focus();return true
 }
 bw.contentView.addChildView(view)
 fitBrowser()
 bw.on('resize',fitBrowser)
 wc.setWindowOpenHandler(({url:u})=>{
   if(/^(blob:|data:)/i.test(u||'')){try{wc.downloadURL(u)}catch{};return {action:'deny'}}
   if(/^https?:\/\//i.test(u||''))openBrowser(m,u)
   return {action:'deny'}
 })
 for(const type of ['will-navigate','will-redirect'])wc.on(type,e=>{
   if(e.isMainFrame!==false&&!/^https?:\/\//i.test(e.url))e.preventDefault()
 })
 wc.on('did-fail-load',(_e,code,_text,u,top)=>{
   if(!top||code===-3||wc.isDestroyed()||!entry.hasPage)return
   entry.error=true;entry.target=u;fitBrowser();send({error:true,url:u,loading:false})
 })
 wc.on('did-start-navigation',e=>{
   if(!e.isMainFrame||e.isSameDocument)return
   entry.error=false;entry.hasPage=e.url!=='about:blank'
   fitBrowser();send({hasPage:entry.hasPage,error:false})
 })
 attachContextMenu(wc,m)
 wc.on('page-title-updated',(_e,title)=>{if(!bw.isDestroyed())bw.setTitle((title||'网页')+' · '+memberLabel(m))})
 wc.on('did-start-loading',()=>send({loading:true}))
 wc.on('did-stop-loading',()=>{send({loading:false});navState()})
 wc.on('did-navigate',navState)
 wc.on('did-navigate-in-page',navState)
 wc.on('found-in-page',(_e,r)=>send({findResult:{active:r.activeMatchOrdinal,matches:r.matches}}))
 const keys=(e,k)=>{
   if(wc.isDestroyed()||k.type!=='keyDown')return
   const code=k.code
   if(k.control&&Object.hasOwn(zoomKeys,code)){e.preventDefault();send({zoom:zoom(wc,zoomKeys[code])})}
   else if(k.control&&code==='KeyW'){e.preventDefault();bw.close()}
   else if(k.control&&code==='KeyT'){e.preventDefault();openBrowser(m)}
   else if(k.control&&code==='KeyJ'){e.preventDefault();win.show();win.focus();notify('',{focus:'downloads'})}
   else if(k.control&&code==='KeyF'){e.preventDefault();bw.webContents.focus();send({focusFind:true})}
   else if(k.control&&code==='KeyL'){e.preventDefault();bw.webContents.focus();send({focusAddress:true})}
   else if(code==='F5'||k.control&&code==='KeyR'){e.preventDefault();wc.reload()}
   else if(k.alt&&code==='ArrowLeft'){e.preventDefault();wc.navigationHistory?.canGoBack()&&wc.navigationHistory.goBack()}
   else if(k.alt&&code==='ArrowRight'){e.preventDefault();wc.navigationHistory?.canGoForward()&&wc.navigationHistory.goForward()}
 }
 wc.on('before-input-event',keys)
 bw.webContents.on('before-input-event',keys)
 bw.on('closed',()=>{browserWindows.delete(shellId);try{if(!wc.isDestroyed())wc.close()}catch{}})
 bw.loadURL(browserUrl).catch(()=>{})
 if(url)entry.navigate(url)
 else wc.loadURL('about:blank').catch(()=>{})
 return bw
}
ipcMain.handle('browser',async(e,d)=>{
 const entry=browserWindows.get(e.sender.id)
 if(!entry||e.senderFrame!==e.sender.mainFrame||e.senderFrame.url!==browserUrl)throw Error()
 const {win:bw,view,member:m}=entry,wc=view.webContents
 if(bw.isDestroyed()||wc.isDestroyed())return false
 const send=state=>{if(!bw.isDestroyed()&&!bw.webContents.isDestroyed())bw.webContents.send('browser-state',state)}
 const nav=wc.navigationHistory
 switch(d.op){
  case 'ready':send({downloads:downloads.state(),error:!!entry.error,zoom:Math.round(wc.getZoomFactor()*100),member:memberLabel(m),url:entry.hasPage?wc.getURL():'',hasPage:entry.hasPage,loading:wc.isLoading(),
    canBack:nav?nav.canGoBack():false,canForward:nav?nav.canGoForward():false});return true
  case 'go':return entry.navigate(resolveInput(d.text))
  case 'search':return entry.navigate('https://www.baidu.com/s?wd='+encodeURIComponent(String(d.text||'').trim()))
  case 'zoom':if(![-.1,0,.1].includes(d.delta))return false;send({zoom:zoom(wc,d.delta)});return true
  case 'new':openBrowser(m);return true
  case 'home':wc.loadURL('about:blank').catch(()=>{});return true
  case 'downloads':win.show();win.focus();notify('',{focus:'downloads'});return true
  case 'back':if(nav?.canGoBack())nav.goBack();return true
  case 'forward':if(nav?.canGoForward())nav.goForward();return true
  case 'reload':if(entry.error)return entry.navigate(entry.target);wc.reload();return true
  case 'stop':wc.stop();return true
  case 'find':wc.findInPage(String(d.text||''),{forward:d.forward!==false,findNext:!!d.next});return true
  case 'findStop':wc.stopFindInPage('clearSelection');return true
  case 'findBar':entry.findOpen=!!d.open;entry.fit();if(!d.open)wc.focus();return true
  default:throw Error()
 }
})
const colors=()=>nativeTheme.shouldUseDarkColors?{color:'#17171a',symbolColor:'#eef0fa'}:{color:'#fcfcfc',symbolColor:'#33374b'}
app.on('second-instance',()=>{if(win&&!win.isDestroyed()){win.restore();win.focus()}})
app.whenReady().then(async()=>{
 downloads=new Downloads(home,app.getPath('downloads'),{dialog,shell},updateDownloads)
 installDownloads((event,item,wc)=>{
   const host=[...browserWindows.values()].find(b=>b.view.webContents===wc)
   if(closing||!host&&!sources.has(wc.id))return event.preventDefault()
   downloads.start(event,item,host?.win||win)
 })
 vault=new Vault(home,safeStorage)
 db=new Accounts(home)
 for(const m of db.list())members.set(m.id,m)
 const wb=ui.window&&[ui.window.x,ui.window.y,ui.window.width,ui.window.height].every(Number.isFinite)
   ?{x:Math.round(ui.window.x),y:Math.round(ui.window.y),width:Math.max(580,Math.round(ui.window.width)),height:Math.max(530,Math.round(ui.window.height))}:{}
 win=new BrowserWindow({width:1360,height:900,...wb,minWidth:580,minHeight:530,titleBarStyle:'hidden',titleBarOverlay:{height:42,...colors()},title:'Muse 协作工作台',icon:path.join(__dirname,'assets','app.ico'),
    webPreferences:{...safe,partition:'local-shell',preload:path.join(__dirname,'preload.cjs')}})
 if(ui.window?.maximized)win.maximize()
 nativeTheme.on('updated',()=>{if(!closing&&win&&!win.isDestroyed())win.setTitleBarOverlay(colors())})
 win.removeMenu()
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
 if(!test){setTimeout(schedule,3000);setInterval(schedule,60000)}
}).catch(()=>{dialog.showErrorBox('协作工作台','启动失败。请检查账号库和本地环境，原始数据已保留。');app.quit()})
app.on('before-quit',()=>{captureUi();saveUi(true)})
app.on('window-all-closed',()=>app.quit())
