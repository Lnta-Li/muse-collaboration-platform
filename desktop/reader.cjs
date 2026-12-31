'use strict'
const {BrowserWindow}=require('electron')
const {prefs,restrict,isMuse}=require('./sessions.cjs')
const {parseUsage,parseWham,parseGeminiUsage}=require('./quota.cjs')
const {providerOf}=require('./providers.cjs')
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
    // Muse 名字只认 muse-name 等专用标记,账号名/邮箱前缀绝不当名字。
    const museRaw=(menu.querySelector('[data-testid="muse-name"],[data-testid="assistant-name"],[data-testid="agent-name"]')||document.querySelector('[data-testid="muse-name"],[data-testid="assistant-name"],[data-testid="agent-name"]'))?.innerText?.trim().split('\n')[0].trim()
    const name=museRaw&&museRaw.length<=64&&!museRaw.includes('@')&&!/^[a-z0-9]{8,}$/.test(museRaw)&&!/^\d+$/.test(museRaw)&&!settings.test(museRaw)?museRaw:''
    return {stage:'menu',point:point(item),name,email}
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
          // 账号中心只有账号名/邮箱/handle,不是 Muse 名字:只取邮箱。
          if(/^[^@\s]+@[^@\s]+$/.test(n))return {email:n}
        }
        return ''
      })()`}])
      if(value&&value.email)return value
      await wait(450)
    }
  }catch{}
  return {}
}

function identity(fixture){
  const visible=e=>e.getBoundingClientRect().width>0
  // Muse 名字(成员C/林晚晚/主Muse等)与账号名、邮箱是三回事:
  // 只认 muse-name 专用标记、头像卡片里头像旁的名字行、头像 aria-label;
  // profile-name/account-name 只用于取邮箱,handle/邮箱前缀一律拒绝。
  const bad=/^(设置|設定|設置|Settings|已连接|未连接|Connected|Disconnected|主账号|登录|登入|Log in|Sign in|新对话|搜索|历史记录|Chats|Home|主页)$/i
  const clean=v=>{
    const s=String(v||'').trim().split('\n')[0].trim()
    if(!s||s.length>64||s.includes('@')||bad.test(s))return ''
    if(/^[a-z0-9]{8,}$/.test(s)||/^\d+$/.test(s))return ''
    return s
  }
  let label=''
  for(const sel of ['[data-testid="muse-name"]','[data-testid="assistant-name"]','[data-testid="agent-name"]','[data-testid="muse-display-name"]']){
    const el=document.querySelector(sel)
    if(el){label=clean(el.innerText||el.textContent);if(label)break}
  }
  const account=document.querySelector('[data-testid="profile-name"],[data-testid="account-name"]')
  const raw=account&&visible(account)?account.innerText.trim():''
  const result={label,email:/^[^@\s]+@[^@\s]+$/.test(raw)?raw:''}
  // 页面右侧头像下方固定是 Muse 名字 + 已连接:以状态文字为锚向上找名字行,
  // 不依赖头像是 img 还是 video,也不依赖头像图片是否加载成功。
  if(!result.label){
    for(const e of document.querySelectorAll('span,div,p')){
      if(e.childElementCount)continue
      if(!/^(已连接|未连接|Connected|Disconnected)$/.test((e.innerText||e.textContent||'').trim()))continue
      let n=e
      for(let i=0;i<5&&n&&!result.label;i++,n=n.parentElement){
        const lines=(n.innerText||n.textContent||'').split('\n').map(s=>s.trim()).filter(Boolean)
        if(lines.length&&lines.length<=5&&(n.innerText||n.textContent||'').length<=100){
          for(const line of lines){const c=clean(line);if(c){result.label=c;break}}
        }
      }
      if(result.label)break
    }
  }
  if(!result.label){
    for(const owner of document.querySelectorAll('[role="img"][aria-label*="Muse"],[data-hatch-avatar-interaction],[data-testid="muse-avatar"]')){
      if(!visible(owner))continue
      const aria=owner.getAttribute('aria-label')||''
      const m=aria.match(/^(.+?)(?:的头像|'s avatar| avatar)$/i)
      result.label=clean(m?m[1]:'')
      let n=owner
      for(let i=0;i<6&&n&&!result.label;i++,n=n.parentElement){
        const lines=(n.innerText||n.textContent||'').split('\n').map(s=>s.trim()).filter(Boolean)
        if(lines.length&&lines.length<=5&&(n.innerText||n.textContent||'').length<=100){
          for(const line of lines){const c=clean(line);if(c){result.label=c;break}}
        }
      }
      if(result.label)break
    }
  }
  const candidates=document.querySelectorAll('[role="img"][aria-label*="Muse"] :is(img,video[data-hatch-avatar-layer]), [data-hatch-avatar-interaction] :is(img,video[data-hatch-avatar-layer]), [data-testid="muse-avatar"] img')
  for(const image of candidates){
    if(!fixture&&!image.currentSrc.startsWith('blob:'+location.origin+'/'))continue
    if(image.tagName!=='IMG'||!visible(image)||!image.naturalWidth||getComputedStyle(image).opacity==='0')continue
    const {x,y,width,height}=image.getBoundingClientRect()
    if(width<24||Math.abs(width-height)>3||x<0||y<0||x+width>innerWidth||y+height>innerHeight)continue
    const owner=image.closest('[role=img],[data-hatch-avatar-interaction],[data-testid="muse-avatar"]')
    if(!owner||width>240||owner.closest('[role=log],article')||[...document.querySelectorAll('dialog[open],[role=dialog]')].some(visible))continue
    if(!owner.contains(document.elementFromPoint(x+width/2,y+height/2))&&!owner.matches('[data-hatch-avatar-interaction]'))continue
    try{
      const canvas=document.createElement('canvas');canvas.width=canvas.height=128
      const ctx=canvas.getContext('2d');ctx.imageSmoothingQuality='high';ctx.drawImage(image,0,0,128,128)
      result.avatar=canvas.toDataURL('image/png')
    }catch{}
    if(!result.label){
      const aria=owner.getAttribute('aria-label')||''
      const m=aria.match(/^(.+?)(?:的头像|'s avatar| avatar)$/i)
      result.label=clean(m?m[1]:'')
    }
    if(!result.label){
      // 头像卡片:向上找行数很少的容器(头像+名字+已连接),取第一行合格名字。
      let n=owner
      for(let i=0;i<6&&n&&!result.label;i++,n=n.parentElement){
        const lines=(n.innerText||'').split('\n').map(s=>s.trim()).filter(Boolean)
        if(lines.length&&lines.length<=4&&(n.innerText||'').length<=80){
          for(const line of lines){const c=clean(line);if(c){result.label=c;break}}
        }
      }
    }
    break
  }
  return result
}
async function portrait(wc,fixture){
  if(!fixture&&!isMuse(wc))return {}
  const info=await wc.executeJavaScriptInIsolatedWorld(1001,[{code:'('+identity.toString()+')('+Boolean(fixture)+')'}])
  if(!fixture&&!isMuse(wc))return {}
  return {avatar:info.avatar,name:info.label,email:info.email||''}
}
async function read(partition,fixture,job){
  const webPreferences={...prefs(partition),backgroundThrottling:false}
  if(job.identity&&!fixture)webPreferences.preload=require('node:path').join(__dirname,'portrait-preload.cjs')
  // 辅助读数窗:不进任务栏/Alt+Tab、不可聚焦、静音,不打扰用户
  const w=new BrowserWindow({show:false,width:1600,height:1000,skipTaskbar:true,focusable:false,webPreferences})
  const wc=w.webContents
  try{wc.setAudioMuted(true)}catch{}
  restrict(wc,()=>{},true)
  const timer=setTimeout(()=>{if(!w.isDestroyed())w.destroy()},70000)
  const ret={}
  if(job.identity&&!fixture){
    wc.ipc.on('still-portrait',(e,png)=>{
      if(e.senderFrame===wc.mainFrame&&isMuse(wc)&&typeof png==='string'&&png.startsWith('data:image/png;base64,')&&png.length<150000)ret.avatar=png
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
      if(job.identity&&(!ret.avatar||!ret.name)&&i<10){
        const info=await portrait(wc,fixture).catch(()=>({}))
        if(info.avatar&&!ret.avatar)ret.avatar=info.avatar
        if(info.name)ret.name=info.name
        if(info.email)ret.email=info.email
      }
      if(!job.quota&&((ret.avatar&&ret.name)||i>=10))break
      if(job.identity&&(!ret.avatar||!ret.name)&&i<2)continue
      if(!job.quota)continue
      const r=await wc.executeJavaScriptInIsolatedWorld(1001,[{code:'('+inspect.toString()+')()'}])
      if(r.login&&++login>4)return {state:'需登录'}
      if(r.name&&!ret.name)ret.name=r.name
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
      if(p.email)ret.email=p.email
    }
    return ret
  }catch{return {...ret,...(job.quota&&!ret.at?{state:'刷新失败'}:{})}}
  finally{clearTimeout(timer);if(!w.isDestroyed())w.destroy()}
}
// ChatGPT/Gemini 额度:离屏窗同分区登录态读取,只回百分比/重置,不回凭据。
// ChatGPT:页内取 /api/auth/session 的 accessToken 后调 wham/usage
// (primary=5小时,secondary=周);token 只在页面内使用,不出页面。
// Gemini:打开 /usage 页解析 Current usage / Weekly limit 文本。
async function readProvider(partition,type,fixture){
  const provider=providerOf(type)
  const w=new BrowserWindow({show:false,width:1280,height:900,skipTaskbar:true,focusable:false,
    webPreferences:{...prefs(partition),backgroundThrottling:false}})
  const wc=w.webContents
  try{wc.setAudioMuted(true)}catch{}
  restrict(wc,()=>{},true,false,null,provider.origins)
  const timer=setTimeout(()=>{if(!w.isDestroyed())w.destroy()},60000)
  try{
    if(fixture){
      await wc.loadURL(fixture)
      await wait(300)
      const text=await wc.executeJavaScriptInIsolatedWorld(1001,[{code:'document.body?document.body.innerText:""'}])
      const q=type==='gemini'?parseGeminiUsage(text):parseWham(JSON.parse(text||'null'))
      return q?{...q,at:Date.now(),state:'已登录'}:{state:'未读到额度'}
    }
    if(type==='chatgpt'){
      await wc.loadURL('https://chatgpt.com/')
      for(let i=0;i<14;i++){
        await wait(i===0?3500:1500)
        if(wc.isDestroyed())break
        const url=wc.getURL()
        if(/auth\.openai\.com|accounts\.google\.com/.test(url))return {state:'需登录'}
        if(!/^https:\/\/chatgpt\.com\//.test(url))continue
        const data=await wc.executeJavaScriptInIsolatedWorld(1001,[{code:`(async()=>{
          try{
            const s=await (await fetch('/api/auth/session',{credentials:'include'})).json().catch(()=>null)
            if(!s||!s.accessToken)return {login:true}
            const headers={Authorization:'Bearer '+s.accessToken,originator:'codex_cli_rs'}
            const acct=s.account&&s.account.id||s.user&&s.user.id
            if(acct)headers['chatgpt-account-id']=acct
            const r=await fetch('/backend-api/wham/usage',{credentials:'include',headers})
            if(!r.ok)return {status:r.status}
            return {usage:await r.json()}
          }catch(e){return {error:String(e&&e.message||e)}}
        })()`}]).catch(()=>null)
        if(data&&data.login)return {state:'需登录'}
        if(data&&data.usage){
          const q=parseWham(data.usage)
          if(q)return {...q,at:Date.now(),state:'已登录'}
          return {state:'未读到额度'}
        }
      }
      return {state:'未读到额度'}
    }
    // gemini
    await wc.loadURL('https://gemini.google.com/usage')
    for(let i=0;i<14;i++){
      await wait(i===0?3500:1500)
      if(wc.isDestroyed())break
      const url=wc.getURL()
      if(/accounts\.google\.com/.test(url))return {state:'需登录'}
      if(!/^https:\/\/gemini\.google\.com\//.test(url))continue
      const text=await wc.executeJavaScriptInIsolatedWorld(1001,[{code:'document.body?document.body.innerText:""'}]).catch(()=>'')
      const q=parseGeminiUsage(text)
      if(q)return {...q,at:Date.now(),state:'已登录'}
      if(/sign in|登录/i.test(text)&&i>4)return {state:'需登录'}
    }
    return {state:'未读到额度'}
  }catch{return {state:'刷新失败'}}
  finally{clearTimeout(timer);if(!w.isDestroyed())w.destroy()}
}
module.exports={read,portrait,readProvider}
