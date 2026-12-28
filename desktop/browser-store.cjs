'use strict'
// 内建浏览器历史/收藏:按成员身份隔离,存 home/browser-data.json。
// 只记 http/https 页面;历史每身份上限 500 条,收藏上限 500 条。
const fs=require('node:fs'),path=require('node:path')
const MAX=500
const cleanUrl=u=>{
  try{
    const x=new URL(String(u||''))
    if(!/^https?:$/.test(x.protocol)||x.username||x.password)return null
    return x.href
  }catch{return null}
}
const cleanTitle=(t,url)=>{
  const s=String(t||'').replace(/\s+/g,' ').trim().slice(0,200)
  if(s)return s
  try{return new URL(url).hostname}catch{return url}
}
class BrowserStore{
  constructor(home){
    this.file=path.join(home,'browser-data.json')
    this.data={history:{},favorites:{}}
    try{
      const saved=JSON.parse(fs.readFileSync(this.file,'utf8'))
      if(saved&&typeof saved==='object'){
        if(saved.history&&typeof saved.history==='object')this.data.history=saved.history
        if(saved.favorites&&typeof saved.favorites==='object')this.data.favorites=saved.favorites
      }
    }catch{}
    this.timer=null
  }
  save(now=false){
    const write=()=>{
      this.timer=null
      try{
        const tmp=this.file+'.tmp'
        fs.writeFileSync(tmp,JSON.stringify(this.data))
        fs.renameSync(tmp,this.file)
      }catch{}
    }
    if(now){clearTimeout(this.timer);write();return}
    if(!this.timer)this.timer=setTimeout(write,500)
  }
  history(id){return Array.isArray(this.data.history[id])?this.data.history[id]:[]}
  favorites(id){return Array.isArray(this.data.favorites[id])?this.data.favorites[id]:[]}
  record(id,url,title){
    const u=cleanUrl(url)
    if(!u)return false
    const list=this.history(id)
    const now=Date.now()
    if(list[0]&&list[0].url===u){
      list[0].time=now
      if(title)list[0].title=cleanTitle(title,u)
    }else{
      list.unshift({url:u,title:cleanTitle(title,u),time:now})
      if(list.length>MAX)list.length=MAX
    }
    this.data.history[id]=list
    this.save()
    return true
  }
  retitle(id,url,title){
    const u=cleanUrl(url)
    if(!u||!title)return
    const hit=this.history(id).find(x=>x.url===u)
    if(hit&&hit.title!==cleanTitle(title,u)){hit.title=cleanTitle(title,u);this.save()}
    const fav=this.favorites(id).find(x=>x.url===u)
    if(fav&&fav.title!==cleanTitle(title,u)){fav.title=cleanTitle(title,u);this.save()}
  }
  removeHistory(id,url){
    this.data.history[id]=this.history(id).filter(x=>x.url!==url)
    this.save(true)
    return this.history(id)
  }
  clearHistory(id){
    this.data.history[id]=[]
    this.save(true)
    return []
  }
  isFavorite(id,url){
    const u=cleanUrl(url)
    return !!u&&this.favorites(id).some(x=>x.url===u)
  }
  toggleFavorite(id,url,title){
    const u=cleanUrl(url)
    if(!u)return null
    const list=this.favorites(id)
    const i=list.findIndex(x=>x.url===u)
    if(i>=0)list.splice(i,1)
    else{
      list.unshift({url:u,title:cleanTitle(title,u),time:Date.now()})
      if(list.length>MAX)list.length=MAX
    }
    this.data.favorites[id]=list
    this.save(true)
    return i<0
  }
  removeFavorite(id,url){
    this.data.favorites[id]=this.favorites(id).filter(x=>x.url!==url)
    this.save(true)
    return this.favorites(id)
  }
}
module.exports={BrowserStore,cleanUrl}
