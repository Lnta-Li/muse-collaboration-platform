'use strict'
const {session}=require('electron')
const origins=['https://muse.ai','https://www.muse.ai','https://auth.muse.ai','https://www.facebook.com','https://www.instagram.com','https://auth.meta.com']
const stores=new Map()
function prefs(id){
  if(!stores.has(id)){
    const s=session.fromPartition(id)
    // muse.ai 按 UA 拦未知应用名(发行版 package.json 的 name/version 会进 UA,返回 4xx);统一成纯 Chrome UA
    s.setUserAgent(s.getUserAgent().replace(/\sElectron\/[\d.]+/,'').replace(/\s[^\s/]+\/[\d.]+(?=\sChrome\/)/,''))
    s.setPermissionRequestHandler((_w,_p,done)=>done(false))
    s.setPermissionCheckHandler(()=>false)
    s.on('will-download',e=>e.preventDefault())
    stores.set(id,s)
  }
  return {session:stores.get(id),sandbox:true,contextIsolation:true,nodeIntegration:false,devTools:false,webSecurity:true}
}
function restrict(wc,blocked,reader=false){
  wc.setWindowOpenHandler(()=>({action:'deny'}))
  for(const event of ['will-navigate','will-redirect'])wc.on(event,e=>{
    const origin=new URL(e.url).origin
    if(e.isMainFrame!==false&&!origins.includes(origin)&&!(reader&&origin==='https://accountscenter.meta.com')){e.preventDefault();blocked()}
  })
}

function isMuse(wc){
  return !wc.isDestroyed()&&/^https:\/\/(www\.)?muse\.ai\//.test(wc.getURL())
}

module.exports={prefs,restrict,isMuse}
