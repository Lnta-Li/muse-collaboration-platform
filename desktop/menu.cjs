'use strict'
const {BrowserWindow,Menu,screen}=require('electron')
const path=require('node:path')
let current
function popup(owner,target,items){
 if(!owner||owner.isDestroyed()||target.isDestroyed())return
 current?.()
 const point=screen.getCursorScreenPoint()
 const area=screen.getDisplayNearestPoint(point).workArea
 const width=Math.min(area.width,274)
 const height=Math.min(area.height,34+items.reduce((n,i)=>n+(i.type==='separator'?11:35),0))
 const clamp=(v,start,end)=>Math.max(start,Math.min(v,end))
 const x=clamp(point.x-9,area.x,area.x+area.width-width)
 const y=clamp(point.y-9,area.y,area.y+area.height-height)
 const original=target.getURL()
 const valid=()=>!owner.isDestroyed()&&!target.isDestroyed()&&original===target.getURL()
 const menu=new BrowserWindow({parent:owner,frame:false,transparent:true,show:false,resizable:false,
   skipTaskbar:true,hasShadow:false,width,height,x,y,webPreferences:{sandbox:true,contextIsolation:true,
    nodeIntegration:false,partition:'local-menu',preload:path.join(__dirname,'menu-preload.cjs')}})
 const wc=menu.webContents
 wc.setWindowOpenHandler(()=>({action:'deny'}))
 wc.on('will-navigate',e=>e.preventDefault())
 const close=()=>{
   if(!menu.isDestroyed())menu.destroy()
   if(current===close)current=null
 }
 current=close
 const finish=index=>{
   if(current!==close)return
   close()
   if(!valid())return
   owner.focus();target.focus()
   const item=items[index]
   if(item&&item.enabled!==false&&item.click)item.click()
 }
 wc.ipc.on('select-item',(e,i)=>{if(e.senderFrame===wc.mainFrame&&Number.isInteger(i))finish(i)})
 menu.once('blur',close)
 menu.once('closed',()=>{if(current===close)current=null})
 menu.loadFile(path.join(__dirname,'menu.html')).then(()=>{
   if(!valid()||current!==close||!owner.isFocused())return close()
   wc.send('show-items',items.map(({type,label,enabled,accelerator})=>({type,label,enabled,accelerator})))
   menu.show()
 }).catch(()=>{
   if(current!==close)return
   close()
   if(valid())Menu.buildFromTemplate(items).popup({window:owner})
 })
}
module.exports={popup}
