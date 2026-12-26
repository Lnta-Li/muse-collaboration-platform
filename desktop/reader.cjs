'use strict'
const {BrowserWindow}=require('electron')
const {prefs,restrict,isMuse}=require('./sessions.cjs')
const {parseUsage}=require('./quota.cjs')
const wait=ms=>new Promise(r=>setTimeout(r,ms))
// This function runs only in the isolated, off-screen settings reader.
function inspect(){
  const text=e=>(e.innerText||'').trim()
  const visible=e=>e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0
  const settings=/^(设置|設定|設置|Settings)$/i
  const point=e=>{
    const b=e.getBoundingClientRect()
    const x=Math.floor(b.x+b.width/2),y=Math.floor(b.y+b.height/2)
    const hit=document.elementFromPoint(x,y)
    if(!hit||!e.contains(hit)&&!hit.contains(e)&&!e.closest('[role=menuitem]')?.contains(hit))return null
    return [x,y]
  }
  const dialog=[...document.querySelectorAll('[role=dialog],dialog[open]')].find(visible)
  if(dialog){
    const lines=text(dialog).split('\n').map(s=>s.trim())
    const i=lines.findIndex(s=>/^(使用情况|使用情況|Usage)$/i.test(s))
    if(i>=0)return {usage:lines.slice(i,i+12).map(s=>s.slice(0,100))}
    const tab=[...dialog.querySelectorAll('button,[role=tab],[role=button]')].find(e=>visible(e)&&/^(通用|General)$/i.test(text(e)))
    return tab?{stage:'general',point:point(tab)}:{}
  }
  const menu=[...document.querySelectorAll('[role=menu]')].find(visible)
  if(menu){
    const options=[...menu.querySelectorAll('[role=menuitem],button,span,div')].filter(e=>visible(e)&&settings.test(text(e)))
    const item=options.find(e=>!e.childElementCount)||options[0]
    if(!item)return {}
    const raw=menu.querySelector('[data-testid="profile-name"],[data-testid="account-name"]')?.innerText?.trim()
    const email=raw&&raw.length<=128&&/^[^@\s]+@[^@\s]+$/.test(raw)?raw:''
    const name=email?email.split('@')[0]:raw
    return {stage:'menu',point:point(item),name:name&&name.length<=64&&!name.includes('@')&&!settings.test(name)?name:'',email}
  }
  const buttons=[...document.querySelectorAll('button,[role=button]')].filter(visible)
  const bt=buttons.find(e=>settings.test(e.getAttribute('aria-label')||e.title)&&e.getBoundingClientRect().x<300)
  if(bt)return {stage:'sidebar',point:point(bt)}
  if(document.querySelector('input[type=password],input[autocomplete=username]')||buttons.some(e=>/^(登录|Log in|Sign in)$/i.test(text(e))))return {login:true}
  return {}
}

async function profile(wc){
  const origin='https://accountscenter.meta.com'
  try{
    await wc.loadURL(origin+'/')
    for(let i=0;i<12;i++){
      if(wc.isDestroyed()||new URL(wc.getURL()).origin!==origin)return {}
      const value=await wc.executeJavaScriptInIsolatedWorld(1001,[{code:`(()=>{
        for(const a of document.querySelectorAll('a[href*="/account_overview/"]')){
          if(!a.querySelector('svg image,img'))continue
          const [n,role]=a.innerText.split(String.fromCharCode(10)).map(s=>s.trim())
          if(!n||!role||(!n.includes('@')&&!/profile|个人资料|个人档案|檔案|个人主页/i.test(role)))continue
          const label=n.startsWith('@')?n.slice(1):n.split('@')[0]
          if(label&&label.length<=64&&!label.includes('@'))return {name:label,email:/^[^@\s]+@[^@\s]+$/.test(n)?n:''}
        }
        return ''
      })()`}])
      if(value&&value.name)return value
      await wait(450)
    }
  }catch{}
  return {}
}

function identity(){
  const visible=e=>e.getBoundingClientRect().width>0
  const account=document.querySelector('[data-testid="profile-name"],[data-testid="account-name"],[data-testid="muse-name"]')
  const raw=account&&visible(account)?account.innerText.trim():''
  const label=raw.split('@')[0].slice(0,64)
  const result={label,email:/^[^@\s]+@[^@\s]+$/.test(raw)?raw:''}
  const candidates=document.querySelectorAll('[role="img"][aria-label*="Muse"] :is(img,video[data-hatch-avatar-layer]), [data-hatch-avatar-interaction] :is(img,video[data-hatch-avatar-layer]), [data-testid="muse-avatar"] img')
  for(const image of candidates){
    if(image.tagName!=='IMG'||!visible(image)||!image.naturalWidth||getComputedStyle(image).opacity==='0')continue
    const {x,y,width,height}=image.getBoundingClientRect()
    if(width<24||Math.abs(width-height)>3||x<0||y<0||x+width>innerWidth||y+height>innerHeight)continue
    const owner=image.closest('[role=img],[data-hatch-avatar-interaction],[data-testid="muse-avatar"]')
    if(!owner||width>240||owner.closest('[role=log],article')||[...document.querySelectorAll('dialog[open],[role=dialog]')].some(visible))continue
    if(!owner.contains(document.elementFromPoint(x+width/2,y+height/2))&&!owner.matches('[data-hatch-avatar-interaction]'))continue
    result.rect={x:Math.ceil(x),y:Math.ceil(y),width:Math.floor(width-1),height:Math.floor(height-1)}
    try{
      const canvas=document.createElement('canvas');canvas.width=canvas.height=96
      canvas.getContext('2d').drawImage(image,0,0,96,96)
      result.avatar=canvas.toDataURL('image/png')
    }catch{}
    break
  }
  return result
}
async function portrait(wc,fixture){
  if(!fixture&&!isMuse(wc))return {}
  const probe=()=>wc.executeJavaScriptInIsolatedWorld(1001,[{code:'('+identity.toString()+')()'}])
  const info=await probe()
  if(info.rect&&!info.avatar&&!fixture&&isMuse(wc)){
    const image=await wc.capturePage(info.rect,{stayHidden:true})
    const after=await probe()
    if(!image.isEmpty()&&isMuse(wc)&&JSON.stringify(after.rect)===JSON.stringify(info.rect)){
      info.avatar=image.resize({width:96,height:96}).toDataURL()
    }
  }
  return {avatar:info.avatar,name:info.label,email:info.email||''}
}
async function read(partition,fixture,job){
  const webPreferences={...prefs(partition),backgroundThrottling:false}
  if(job.identity&&!fixture)webPreferences.preload=require('node:path').join(__dirname,'portrait-preload.cjs')
  const w=new BrowserWindow({show:false,width:1360,height:900,webPreferences})
  const wc=w.webContents
  restrict(wc,()=>{},true)
  const timer=setTimeout(()=>{if(!w.isDestroyed())w.destroy()},70000)
  const ret={}
  if(job.identity&&!fixture){
    wc.ipc.on('still-portrait',(e,png)=>{
      if(e.senderFrame===wc.mainFrame&&isMuse(wc)&&typeof png==='string'&&png.startsWith('data:image/png;base64,')&&png.length<150000)ret.avatar=png
    })
    wc.ipc.on('still-visible',async e=>{
      if(e.senderFrame!==wc.mainFrame||ret.avatar||!isMuse(wc))return
      const info=await portrait(wc,false).catch(()=>({}))
      if(!ret.avatar&&info.avatar)ret.avatar=info.avatar
    })
  }
  try{
    await wc.loadURL(fixture||'https://muse.ai/')
    let login=0
    const clicks={}
    for(let i=0;i<28;i++){
      await wait(fixture?220:i===0?4200:i<4?2100:900)
      if(!fixture&&!isMuse(wc)){
        if(/^https:\/\/auth\.(muse\.ai|meta\.com)\//.test(wc.getURL())&&i>10)return {state:'需登录'}
        continue
      }
      if(job.identity&&!ret.avatar&&i<5){
        const info=await portrait(wc,fixture).catch(()=>({}))
        if(info.avatar&&!ret.avatar)ret.avatar=info.avatar
        if(info.name)ret.name=info.name
        if(info.email)ret.email=info.email
      }
      if(!job.quota&&(ret.avatar||i>=4))break
      if(job.identity&&!ret.avatar&&i<2)continue
      if(!job.quota)continue
      const r=await wc.executeJavaScriptInIsolatedWorld(1001,[{code:'('+inspect.toString()+')()'}])
      if(r.login&&++login>4)return {state:'需登录'}
      if(r.name)ret.name=r.name
      if(r.email)ret.email=r.email
      if(r.usage){
        const q=parseUsage(r.usage)
        if(q&&(q.week!=null&&q.bonus!=null||i>20)){
          Object.assign(ret,q,{at:Date.now(),state:'已登录'})
          break
        }
      }
      if(r.point&&i-(clicks[r.stage]??-5)>=4){
        const [x,y]=r.point
        clicks[r.stage]=i
        for(const type of ['mouseMove','mouseDown','mouseUp'])wc.sendInputEvent({type,x,y,button:'left',clickCount:1})
      }
    }
    if(job.quota&&!ret.at)ret.state='未读到额度'
    if(!fixture&&job.needName&&(!ret.name||!ret.email)&&(clicks.menu!=null||ret.avatar)){
      const p=await profile(wc)
      if(p.name&&!ret.name)ret.name=p.name
      if(p.email)ret.email=p.email
    }
    return ret
  }catch{return {...ret,...(job.quota&&!ret.at?{state:'刷新失败'}:{})}}
  finally{clearTimeout(timer);if(!w.isDestroyed())w.destroy()}
}
module.exports={read,portrait}
