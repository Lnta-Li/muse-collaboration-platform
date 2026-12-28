'use strict'
const fs=require('node:fs'),path=require('node:path')
const {randomUUID}=require('node:crypto')

// The network may suggest a name, never a directory or a device.
function filename(input){
 let s=path.win32.basename(String(input||'')).replace(/[<>:"/\\|?*\x00-\x1f\u202a-\u202e\u2066-\u2069]/g,'_').trim().replace(/[. ]+$/,'')
 if(!s)s='download'
 if(/^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i.test(s))s='_'+s
 const ext=path.extname(s)
 return s.length<=160?s:s.slice(0,132)+(ext.length<=24?ext:'.bin')
}
function ordinary(name){
 return /\.(png|jpe?g|webp|gif|avif|bmp|tiff?|pdf|txt|csv|json|md|docx|pptx|xlsx|mp[34]|m4[av]|wav|flac|webm|mov|zip|7z|rar)$/i.test(name)
}
function available(folder){
 try{fs.accessSync(folder,fs.constants.W_OK);return fs.statSync(folder).isDirectory()}catch{return false}
}
function unique(folder,name,blocked){
 const {name:stem,ext}=path.parse(name)
 for(let i=0;i<1000;i++){
   const file=path.join(folder,i?stem+' ('+i+')'+ext:name)
   if(!fs.existsSync(file)&&!blocked.has(file.toLowerCase()))return file
 }
 throw Error('Name unavailable')
}
class Downloads{
 constructor(home,base,api,changed){
   this.file=path.join(home,'downloads.json')
   this.api=api;this.changed=changed;this.base=base
   this.items=new Map();this.busy=new Set();this.handled=new WeakSet()
   this.config={folder:base,ask:true}
   try{
     const {folder,ask,records}=JSON.parse(fs.readFileSync(this.file,'utf8'))
     if(typeof folder==='string'&&path.isAbsolute(folder)&&typeof ask==='boolean')this.config={folder,ask}
     // 已完成/失败记录跨重启保留(进行中不恢复);只记路径,不动文件本体。
     if(Array.isArray(records))for(const r of records.slice(0,40)){
       if(r&&typeof r.id==='string'&&typeof r.name==='string'&&typeof r.file==='string'&&path.isAbsolute(r.file))
         this.items.set(r.id,{id:r.id,item:null,name:r.name,file:r.file,
           state:['completed','cancelled','interrupted'].includes(r.state)?r.state:'interrupted',
           paused:false,received:+r.received||0,total:+r.total||0,memberId:r.memberId||null,time:+r.time||0})
     }
   }catch{}
 }
 state(){
   return {...this.config,items:[...this.items.values()].reverse().map(({id,name,state,received,total,paused,item,memberId,time})=>({id,name,state,received,total,paused,active:!!item,memberId:memberId||null,time:time||0}))}
 }
 persist(){
   try{
     const records=[...this.items.values()].filter(r=>!r.item).slice(-40)
       .map(({id,name,file,state,received,total,memberId,time})=>({id,name,file,state,received,total,memberId:memberId||null,time:time||0}))
     fs.writeFileSync(this.file+'.tmp',JSON.stringify({...this.config,records}))
     fs.renameSync(this.file+'.tmp',this.file)
   }catch{}
 }
 configure(patch){
   const next={...this.config,...patch}
   if(typeof next.ask!=='boolean'||!path.isAbsolute(next.folder)||!next.ask&&!available(next.folder))throw Error()
   this.config=next
   this.persist()
   return this.state()
 }
 async command(d,owner){
   if(d.op==='downloads')return this.state()
   if(d.op==='chooseFolder'){
     const result=await this.api.dialog.showOpenDialog(owner,{title:'选择下载文件夹',defaultPath:this.config.folder,properties:['openDirectory','createDirectory']})
     return result.canceled?this.state():this.configure({folder:result.filePaths[0],ask:false})
   }
   if(d.op==='askDownload')return this.configure({ask:d.ask})
   if(d.op==='openDownloads'){
     if(!available(this.config.folder)||await this.api.shell.openPath(this.config.folder))throw Error()
   }else if(d.op==='clearDownloads'){
     for(const [id,row] of this.items)if(!row.item&&(!d.memberId||!row.memberId||row.memberId===d.memberId))this.items.delete(id)
     this.persist()
   }else{
     const row=this.items.get(d.id)
     if(!row)throw Error()
     if(d.op==='reveal'&&row.state==='completed'&&fs.existsSync(row.file))this.api.shell.showItemInFolder(row.file)
     else if(d.op==='openFile'&&row.state==='completed'&&fs.existsSync(row.file))await this.api.shell.openPath(row.file)
     else if(d.op==='removeDownload'&&!row.item){this.items.delete(d.id);this.persist()}
     else if(d.op==='cancelDownload'&&row.item)row.item.cancel()
     else if(d.op==='pauseDownload'&&row.item){
       if(row.item.isPaused())row.item.resume()
       else row.item.pause()
       row.paused=row.item.isPaused()
     }else throw Error()
   }
   this.changed()
   return this.state()
 }
 start(event,item,owner,memberId=null){
   if(this.handled.has(item))return
   this.handled.add(item)
   const name=filename(item.getFilename())
   const {ask,folder}=this.config
   const ok=available(folder)
   let file
   try{
     const proposed=unique(ok?folder:this.base,name,this.busy)
     if(ask||!ok||!ordinary(name)){
       file=this.api.dialog.showSaveDialogSync(owner,{title:ok?'保存文件':'原目录不可用，请另选位置',defaultPath:proposed})
       if(!file){event.preventDefault();return}
     }else file=proposed
     if(this.busy.has(file.toLowerCase()))throw Error()
     item.setSavePath(file)
   }catch{
     event.preventDefault()
     this.api.dialog.showErrorBox('无法下载','请检查文件夹权限，或选择未被占用的文件名。')
     return
   }
   this.busy.add(file.toLowerCase())
   const row={id:randomUUID(),item,name:path.basename(file),file,state:'progressing',paused:false,received:0,total:item.getTotalBytes(),memberId:memberId||null,time:Date.now()}
   this.items.set(row.id,row)
   const update=(_e,state)=>{
     row.state=state;row.received=item.getReceivedBytes();row.total=item.getTotalBytes();row.paused=item.isPaused()
     this.changed()
   }
   item.on('updated',update)
   item.once('done',(_e,state)=>{
     item.off('updated',update)
     this.busy.delete(file.toLowerCase())
     row.item=null;row.state=state;row.paused=false
     for(const [id,r] of this.items)if(this.items.size>40&&!r.item)this.items.delete(id)
     this.persist()
     this.changed(state)
   })
   this.changed('started')
 }
}
module.exports={Downloads,filename,ordinary,unique}
