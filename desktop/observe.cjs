'use strict'
// Sandboxed, isolated preload. No page-facing API, message text or media URLs.
const {ipcRenderer}=require('electron')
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
