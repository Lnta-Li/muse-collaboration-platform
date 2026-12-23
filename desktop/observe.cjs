'use strict'
// Sandboxed, isolated preload. No page-facing API, message text or media URLs.
const {ipcRenderer}=require('electron')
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
    let msgArmed=false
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
      msgArmed=false;setTimeout(()=>{document.querySelectorAll(msgSel).forEach(e=>msgSeen.add(e.dataset.messageId));msgArmed=true},2500)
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
        for(const h of hits){const mid=h.dataset.messageId;if(mid&&!msgSeen.has(mid)){msgSeen.add(mid);emit('message')}}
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
