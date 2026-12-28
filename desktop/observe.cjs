'use strict'
// Sandboxed, isolated preload. No page-facing API, message text or media URLs.
const {ipcRenderer}=require('electron')
// AI 操作接管/交还:页面特效胶囊按钮经 postMessage 通知主进程(仅暂停/继续,低风险)
addEventListener('message',e=>{
  if(e.source===window&&e.data&&(e.data.__aiTakeover==='takeover'||e.data.__aiTakeover==='return'))
    ipcRenderer.send('ai-takeover',e.data.__aiTakeover)
})
// Observe success messages only. Never inspect values, submitted data or OTPs.
if(process.isMainFrame&&(['https://muse.ai','https://www.muse.ai','https://auth.muse.ai','https://auth.meta.com','https://accountscenter.meta.com','https://accountscenter.facebook.com'].includes(location.origin)||location.protocol==='data:')){
 addEventListener('DOMContentLoaded',()=>{
   const success=/^(?:(?:你的|您的)?密码(?:已(?:成功)?(?:修改|更新|更改|设置|重置)|(?:修改|更新|更改|设置|重置)成功)|(?:你|您)已(?:经)?(?:成功)?(?:修改|更新|更改|设置|重置)(?:了)?(?:你的|您的)?密码|(?:your )?password (?:has been |was )?(?:successfully )?(?:changed|updated|set|reset)(?: successfully)?|you(?:'ve| have) (?:successfully )?(?:changed|updated|set|reset) your password)[!！。.]?$/i
   const selector='[role=alert],[role=status],[role=dialog],[role=alertdialog],[data-testid*=toast],dialog[open],h1,h2'
   const check=el=>{
     if(!el||!el.isConnected||el.closest('[role=log],article,[data-message-id],[contenteditable=true]')||!el.getClientRects().length)return
     if((el.innerText||'').split(/\n/).slice(0,3).some(t=>success.test(t.trim())))ipcRenderer.send('password-confirmed')
   }
   const watch=new MutationObserver(changes=>{
     const found=new Set()
     for(const c of changes){
       found.add((c.target.parentElement?.closest(selector)))
       if(c.target.nodeType===1&&c.target.matches(selector))found.add(c.target)
       for(const n of c.addedNodes)if(n.nodeType===1){
         if(n.matches(selector))found.add(n)
         n.querySelectorAll(selector).forEach(x=>found.add(x))
       }
     }
     found.forEach(check)
   })
   watch.observe(document.body,{subtree:true,childList:true,characterData:true})
   document.querySelectorAll(selector).forEach(check)
 },{once:true})
}
if(process.isMainFrame&&['https://muse.ai','https://www.muse.ai','data:'].includes(location.origin==='null'?location.protocol:location.origin)){
  const emit=(type,value)=>ipcRenderer.send('muse-signal',type,value)
  const sendAction=e=>{
    if(!e.isTrusted||!e.target?.closest)return
    const send=e.target.closest('button[aria-label="发送"],button[aria-label="Send"],button[data-testid="send-message"]')
    const editor=e.target.closest('[contenteditable=true],textarea')
    if(send&&!send.disabled||editor&&e.key==='Enter'&&!e.shiftKey&&!e.isComposing)emit('activity')
  }
  addEventListener('keydown',sendAction,true)
  addEventListener('click',sendAction,true)
  addEventListener('DOMContentLoaded',()=>{
    const warnings='[role=alert],[role=status],[role=alertdialog],[role=dialog],[data-testid*=toast]'
    const task='[data-task-id][data-task-status],[data-generation-id][data-generation-status]'
    const seen=new Set(),running=new Set(),done=new Set(),msgSeen=new Set()
    let msgArmed=false,armTimer
    const msgSel='[data-message-id]'
    const inspect=e=>{
      if(!e||!e.isConnected)return
      if(e.matches(warnings)&&!e.querySelector('textarea,[contenteditable=true],[role=log]')&&e.getBoundingClientRect().width){
        const t=e.innerText
        if(t.length<480&&/视频|video/i.test(t)&&/已用|已达|耗尽|无法再|不能再|limit|exhaust|reached|used up|out of/i.test(t))emit('warning',t.replace(/\s+/g,' '))
      }
      if(!e.matches(task))return
      const d=e.dataset,id=d.taskId||d.generationId,state=d.taskStatus||d.generationStatus
      if(!id||id.length>180||!e.getBoundingClientRect().width)return
      if(/^(running|generating|in_progress)$/.test(state)&&!seen.has(id)){
        seen.add(id);running.add(id);emit('activity')
      }
      if(/^(cancelled|canceled|failed|error)$/.test(state)){running.delete(id);seen.add(id)}
      if(state!=='completed'||!running.has(id))return
      if(!done.has(id)){done.add(id);emit('complete')}
      const v=e.querySelector('video:not([data-hatch-avatar-layer])')
      const resultId=e.dataset.resultId||v?.dataset.resultId
      if(!v||!resultId||!Number.isFinite(v.duration)||v.duration<=0||v.closest('[data-hatch-avatar-interaction]'))return
      if(e.dataset.source!=='generated'&&e.dataset.mediaSource!=='generated')return
      if(v.getBoundingClientRect().width&&resultId.length<200){
        emit('result',{id:resultId,seconds:v.duration});running.delete(id)
      }
    }
    // Mounts, route changes and history navigation never count as new results.
    let route=location.href
    function reset(){
      route=location.href
      running.clear()
      document.querySelectorAll(task).forEach(e=>seen.add(e.dataset.taskId||e.dataset.generationId))
      document.querySelectorAll(msgSel).forEach(e=>msgSeen.add(e.dataset.messageId))
      msgArmed=false;clearTimeout(armTimer);armTimer=setTimeout(()=>{document.querySelectorAll(msgSel).forEach(e=>msgSeen.add(e.dataset.messageId));msgArmed=true},2500)
    }
    reset()
    document.addEventListener('loadedmetadata',e=>inspect(e.target.closest?.(task)),true)
    const selector=warnings+','+task+','+msgSel
    const observer=new MutationObserver(changes=>{
      if(route!==location.href)reset()
      const nodes=new Set()
      for(const c of changes){
        const target=c.target.nodeType===1?c.target:c.target.parentElement
        nodes.add(target?.closest(selector))
        for(const n of c.addedNodes)if(n.nodeType===1){
          if(n.matches(selector))nodes.add(n)
          n.querySelectorAll(selector).forEach(el=>nodes.add(el))
        }
      }
      nodes.forEach(inspect)
      if(msgArmed)for(const c of changes)for(const n of c.addedNodes)if(n.nodeType===1){
        const hits=n.matches(msgSel)?[n]:[...n.querySelectorAll(msgSel)]
        for(const h of hits){const mid=h.dataset.messageId;if(mid&&!msgSeen.has(mid)&&!h.closest('[data-role=user],[data-author-role=user],[data-message-author-role=user]')){msgSeen.add(mid);emit('message')}}
      }
      if(!ready)login()
    })
    observer.observe(document.body,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['data-task-status','data-generation-status','data-result-id']})
    let ready=false
    const login=()=>{
      if(document.querySelector('button[aria-label="设置"],button[aria-label="Settings"]')){
        if(!ready)emit('ready')
        ready=true;return true
      }
    }
    login()
    // Reuse the observer for slow sign-ins, even after a long MFA pause.
  },{once:true})
}
// ===== 内建浏览器多站点密码:输入框旁下拉填充(Edge式),多步登录跨页跟随 =====
// Runs in every frame (nodeIntegrationInSubFrames) so iframe logins work too;
// credentials are keyed by this frame's origin and checked again in main.
if(/^https?:$/.test(location.protocol)){
  const USER_HINT=/user|login|account|email|e-mail|phone|mobile|账号|帐号|账户|邮箱|邮件|手机|用户名|登录名/i
  const OTP_HINT=/one-time|otp|verify|verification|captcha|验证码|校验码/i
  const visible=el=>!!el&&el.isConnected&&!el.disabled&&el.type!=='hidden'&&
    el.getClientRects().length>0&&getComputedStyle(el).visibility!=='hidden'
  const hintOf=el=>[el.autocomplete,el.name,el.id,el.placeholder,el.getAttribute('aria-label')].filter(Boolean).join(' ')
  const isPassword=el=>el?.tagName==='INPUT'&&el.type==='password'&&visible(el)
  const isUsername=(el,hasPw)=>{
    if(el?.tagName!=='INPUT'||!visible(el)||!['text','email','tel',''].includes(el.type))return false
    const hint=hintOf(el)
    if(OTP_HINT.test(hint))return false
    if(/username|email/.test(el.autocomplete||''))return true
    if(USER_HINT.test(hint))return true
    // Same-page login without hints: nearest text field before the password.
    return !!hasPw
  }
  const fields=()=>{
    const inputs=[...document.querySelectorAll('input')].filter(visible)
    const pw=inputs.find(isPassword)||null
    const users=inputs.filter(el=>el!==pw&&isUsername(el,!!pw))
    const user=(pw?users.filter(e=>e.compareDocumentPosition(pw)&Node.DOCUMENT_POSITION_FOLLOWING).at(-1):null)||users[0]||null
    return {pw,user}
  }
  const kindOf=el=>{
    if(isPassword(el))return 'password'
    const {pw}=fields()
    return isUsername(el,!!pw)?'username':null
  }
  // Remember the account chosen/typed in step 1 so the password step can
  // preselect it after a route change. Login name only, never the password.
  const rememberKey='__lab_login_'+location.origin
  const remembered=()=>{try{return sessionStorage.getItem(rememberKey)||''}catch{return ''}}
  const remember=login=>{try{login?sessionStorage.setItem(rememberKey,login):sessionStorage.removeItem(rememberKey)}catch{}}
  let box=null,anchor=null,accounts=null,loading=null
  const hide=()=>{box?.remove();box=null;anchor=null}
  const setValue=(el,v)=>{
    if(!el)return
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,v)
    el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:v}))
    el.dispatchEvent(new Event('change',{bubbles:true}))
  }
  const fill=async login=>{
    let c=null
    try{c=await ipcRenderer.invoke('site-credential-fill',location.origin,login)}catch{}
    if(!c)return
    const {pw,user}=fields(),kind=anchor?kindOf(anchor):null
    if(kind==='password'||!user){
      setValue(pw,c.password)
      if(user&&!user.value)setValue(user,c.login)
    }else{
      setValue(user,c.login)
      if(pw)setValue(pw,c.password)
    }
    remember(c.login);hide()
    ;(pw&&kind!=='password'?pw:anchor)?.focus()
  }
  const place=()=>{
    if(!box||!anchor||!anchor.isConnected)return hide()
    const r=anchor.getBoundingClientRect()
    if(!r.width)return hide()
    const width=Math.max(240,Math.min(r.width,420))
    box.style.width=width+'px'
    box.style.left=Math.max(8,Math.min(r.left,innerWidth-width-8))+'px'
    const below=r.bottom+6,boxH=box.offsetHeight||120
    box.style.top=(below+boxH>innerHeight-8&&r.top-boxH-6>8?r.top-boxH-6:below)+'px'
  }
  const show=async el=>{
    const kind=kindOf(el)
    if(!kind)return hide()
    anchor=el
    if(!accounts){
      loading=loading||ipcRenderer.invoke('site-credential-offer',location.origin)
        .then(r=>accounts=Array.isArray(r?.accounts)?r.accounts:(r?.login?[r.login]:[]))
        .catch(()=>accounts=[])
      await loading;loading=null
      if(anchor!==el||document.activeElement!==el)return
    }
    if(!accounts.length)return hide()
    hide();anchor=el
    box=document.createElement('div')
    box.setAttribute('data-lab-credential-box','')
    box.style.cssText='position:fixed;z-index:2147483647;background:#fff;color:#1b1e28;border:1px solid #d8dce6;border-radius:10px;box-shadow:0 10px 32px rgba(15,23,42,.22);padding:6px;font:14px/1.45 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif;box-sizing:border-box'
    const head=document.createElement('div')
    head.textContent='已保存的账号'
    head.style.cssText='padding:5px 10px 3px;font-size:12px;color:#7a8194'
    box.append(head)
    const last=remembered()
    const ordered=[...accounts].sort((a,b)=>(b===last)-(a===last))
    for(const login of ordered){
      const item=document.createElement('button')
      item.type='button'
      item.setAttribute('data-lab-credential-item',login)
      item.style.cssText='display:flex;align-items:center;gap:10px;width:100%;text-align:left;background:none;border:0;border-radius:7px;padding:8px 10px;cursor:pointer;color:inherit;font:inherit;box-sizing:border-box'
      const key=document.createElement('span')
      key.textContent='🔑';key.style.cssText='font-size:15px;flex:none'
      const text=document.createElement('span')
      text.style.cssText='min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap'
      text.textContent=login
      const dots=document.createElement('span')
      dots.textContent='••••••••';dots.style.cssText='margin-left:auto;color:#9aa1b5;letter-spacing:2px;flex:none'
      item.append(key,text,dots)
      item.onmouseenter=()=>item.style.background='#eef3fd'
      item.onmouseleave=()=>item.style.background='none'
      item.onmousedown=e=>e.preventDefault()
      item.onclick=()=>fill(login)
      box.append(item)
    }
    document.body.append(box);place()
  }
  addEventListener('focusin',e=>{if(kindOf(e.target))show(e.target);else if(!box?.contains(e.target))hide()},true)
  addEventListener('click',e=>{
    if(box?.contains(e.target))return
    if(kindOf(e.target))show(e.target)
  },true)
  addEventListener('focusout',e=>{
    if(anchor&&e.target===anchor)setTimeout(()=>{if(document.activeElement!==anchor&&!box?.contains(document.activeElement))hide()},120)
  },true)
  addEventListener('keydown',e=>{if(e.key==='Escape')hide()},true)
  addEventListener('scroll',place,true)
  addEventListener('resize',place)
  // Step transitions (X-style): a password field appearing already focused,
  // or the anchored field being replaced, re-offers beside the new field.
  let lastActive=null
  const watch=()=>{
    if(anchor&&!anchor.isConnected)hide()
    const active=document.activeElement
    // Only auto-offer when focus moved to a (new) login field, e.g. the
    // password step autofocuses; never resurrect after Escape/blur hide.
    if(active!==lastActive){
      lastActive=active
      if(active&&kindOf(active)&&anchor!==active)show(active)
    }else if(box)place()
  }
  addEventListener('DOMContentLoaded',()=>{
    new MutationObserver(watch).observe(document.body,{childList:true,subtree:true})
    watch()
  },{once:true})
  // Capture for save prompt: same-page or multi-step (username from step 1).
  let captured=''
  const capture=()=>{
    const {pw,user}=fields()
    const login=(user?.value||remembered()||'').trim()
    if(!pw?.value||!login)return
    remember(login)
    const mark=login+'\n'+pw.value
    if(mark===captured)return
    captured=mark
    ipcRenderer.send('site-credential-captured',{origin:location.origin,login,password:pw.value})
  }
  addEventListener('input',e=>{
    if(kindOf(e.target)==='username'&&e.target.value.trim())remember(e.target.value.trim())
  },true)
  addEventListener('submit',capture,true)
  addEventListener('click',e=>{
    if(e.target?.closest?.('button,[type=submit],[role=button]'))setTimeout(capture,0)
  },true)
  addEventListener('keydown',e=>{if(e.key==='Enter'&&isPassword(e.target))capture()},true)
}
