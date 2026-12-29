'use strict'
const {BrowserWindow,Menu,screen}=require('electron')
const path=require('node:path')
const {menuWindowHeight}=require('./app-settings.cjs')
// 菜单窗口预热复用:右键只换内容+定位+显示,不再每次新建窗口冷启动渲染进程。
let pool=null,current=null,seq=0,menuTheme='system'
function setTheme(t){menuTheme=['light','dark','system'].includes(t)?t:'system'}
function ensureMenu(owner){
 if(pool&&!pool.win.isDestroyed())return pool
 const win=new BrowserWindow({parent:owner&&!owner.isDestroyed()?owner:undefined,frame:false,transparent:true,backgroundColor:'#00000000',show:false,
  resizable:false,skipTaskbar:true,hasShadow:false,width:274,height:120,webPreferences:{sandbox:true,contextIsolation:true,
   nodeIntegration:false,backgroundThrottling:false,partition:'local-menu',preload:path.join(__dirname,'menu-preload.cjs')}})
 const entry={win,ready:false,failed:false}
 pool=entry
 const wc=win.webContents
 wc.setWindowOpenHandler(()=>({action:'deny'}))
 wc.on('will-navigate',e=>e.preventDefault())
 wc.ipc.on('select-item',(e,i)=>{if(e.senderFrame===wc.mainFrame&&Number.isInteger(i)&&current)current.finish(i)})
 wc.ipc.on('menu-painted',(e,token)=>{if(e.senderFrame===wc.mainFrame&&current&&current.token===token)current.show()})
 win.on('blur',()=>{if(current&&current.shown&&!win.isFocused())current.dismiss()})
 win.once('closed',()=>{if(pool===entry)pool=null;if(current&&current.entry===entry)current=null})
 wc.once('render-process-gone',()=>{if(pool===entry)pool=null;if(!win.isDestroyed())win.destroy()})
 win.loadFile(path.join(__dirname,'menu.html')).then(()=>{
   entry.ready=true
   if(current&&current.entry===entry)current.send()
 }).catch(()=>{
   entry.failed=true
   if(pool===entry)pool=null
   if(!win.isDestroyed())win.destroy()
   if(current&&current.entry===entry)current.fallback()
 })
 return entry
}
function warmup(owner){try{ensureMenu(owner)}catch{}}
function popup(owner,target,items){
 if(!owner||owner.isDestroyed()||target.isDestroyed())return
 if(current)current.dismiss()
 const point=screen.getCursorScreenPoint()
 const area=screen.getDisplayNearestPoint(point).workArea
 const width=Math.min(area.width,278)
 // 高度按内容全量计算(公式与 menu.html 盒模型对齐),不钳制到工作区高度:
 // 钳制会让 main 内容溢出并出现滚动条。项数再多也整菜单展开,顶边贴工作区顶。
 const height=menuWindowHeight(items)
 const clamp=(v,start,end)=>Math.max(start,Math.min(v,end))
 const x=clamp(point.x-11,area.x,area.x+area.width-width)
 const y=height>=area.height?area.y:clamp(point.y-11,area.y,area.y+area.height-height)
 const original=target.getURL()
 const valid=()=>!owner.isDestroyed()&&!target.isDestroyed()&&original===target.getURL()
 const entry=ensureMenu(owner)
 const session={entry,token:++seq,shown:false}
 current=session
 session.dismiss=()=>{
   if(current!==session)return
   clearTimeout(session.paintTimer)
   current=null
   if(!entry.win.isDestroyed()){try{entry.win.setOpacity(0)}catch{};if(entry.win.isVisible())entry.win.hide()}
 }
 session.finish=index=>{
   if(current!==session)return
   session.dismiss()
   if(!valid())return
   owner.focus();target.focus()
   const item=items[index]
   if(item&&item.enabled!==false&&item.click)item.click()
 }
 session.fallback=()=>{
   if(current!==session)return
   current=null
   if(valid())Menu.buildFromTemplate(items).popup({window:owner})
 }
 session.send=()=>{
   if(current!==session||entry.win.isDestroyed())return
   entry.win.webContents.send('show-items',{token:session.token,theme:menuTheme,
    items:items.map(({type,label,enabled,accelerator})=>({type,label,enabled,accelerator}))})
 }
 session.show=()=>{
   if(current!==session||entry.win.isDestroyed())return
   if(!valid())return session.dismiss()
   session.shown=true
   clearTimeout(session.paintTimer)
   // 先以 opacity 0 显示窗口,等合成器呈现新帧后再揭开,避免旧内容/旧尺寸闪一帧
   if(!entry.win.isVisible())entry.win.showInactive()
   setTimeout(()=>{if(current===session&&!entry.win.isDestroyed()){try{entry.win.setOpacity(1)}catch{}entry.win.focus()}},32)
 }
 try{
   // 多标签轮流右键:不 hide/show 窗口(旧帧会在新位置/新尺寸闪现),只降透明度后换内容尺寸
   entry.win.setOpacity(0)
   if(entry.win.getParentWindow()!==owner)entry.win.setParentWindow(owner)
   const b=entry.win.getBounds()
   if(b.x!==x||b.y!==y||b.width!==width||b.height!==height)entry.win.setBounds({x,y,width,height})
 }catch{return session.fallback()}
 // 绘制回执丢失时兜底显示,避免菜单无响应
 session.paintTimer=setTimeout(()=>{if(current===session&&!session.shown)session.show()},220)
 if(entry.ready)session.send()
 else if(entry.failed)session.fallback()
}
module.exports={popup,warmup,setTheme}
