'use strict'
const MIN=60000,HOUR=60*MIN
function interval(m,now=Date.now()){
  return now-m.lastActivity<30*MIN?10*MIN:6*HOUR
}
function due(m,now=Date.now(),reason='timer'){
  const s=m.snapshot
  const forced=reason==='manual'||reason==='login'
  const delay=Math.min(6*HOUR,10*MIN*2**Math.min(6,Math.max(0,(s.failures||0)-1)))
  const backoff=s.failures&&now-s.checked<delay
  const quota=forced||(!backoff&&(!s.at||now-s.at>=(reason==='complete'?5*MIN:interval(m,now))))
  const avatarDelay=Math.min(HOUR,5*MIN*2**Math.min(4,Math.max(0,(s.avatarFailures||0)-1)))
  const identity=forced||(!s.avatarChecked||now-s.avatarChecked>=(s.avatarFailures?avatarDelay:HOUR))
  return {quota,identity,manual:forced}
}
function queue(run,report){
  const pending=new Map()
  let busy=null,closed=false,waiting=false
  async function next(){
    if(closed||busy||waiting||!pending.size)return
    const [id,job]=pending.entries().next().value
    pending.delete(id);busy={id,...job}
    try{await run(id,job)}catch{report(id,{error:'读取失败，请稍后刷新'})}
    finally{
      busy=null
      if(!pending.has(id))report(id,{scanning:false})
      waiting=true
      setTimeout(()=>{waiting=false;next()},500)
    }
  }
  return {
    push(id,job){
      if(closed||!job.quota&&!job.identity)return
      if(busy?.id===id&&!job.login){
        job={quota:job.quota&&!busy.quota,identity:job.identity&&!busy.identity,manual:job.manual}
        if(!job.quota&&!job.identity)return
      }
      const prev=pending.get(id)
      pending.set(id,{quota:job.quota||!!prev?.quota,identity:job.identity||!!prev?.identity,manual:job.manual||!!prev?.manual,login:job.login||!!prev?.login})
      if(!prev)report(id,{scanning:true})
      next()
    },
    ids:()=>[...pending.keys(),busy?.id].filter(Boolean),
    drop:id=>pending.delete(id),
    stop(){closed=true;pending.clear()}
  }
}
module.exports={MIN,HOUR,interval,due,queue}
