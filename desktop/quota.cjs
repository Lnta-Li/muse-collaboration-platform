const WEEK=7*86400000
function parseUsage(lines){
  const start=lines.findIndex(s=>/^(使用情况|使用情況|Usage)$/i.test(s))
  if(start<0)return null
  const rows=lines.slice(start+1,start+12)
  const extra=rows.findIndex(s=>/额外|額外|extra usage|additional usage/i.test(s))
  const free=extra<0?rows:rows.slice(0,extra)
  const rest=extra<0?[]:rows.slice(extra)
  function used(arr){
    for(const line of arr){
      const m=line.match(/(?:已使用|已用|used)\s*(\d+(?:\.\d+)?)\s*%/i)||line.match(/(\d+(?:\.\d+)?)\s*%\s*(?:used|已使用)/i)
      if(m&&+m[1]<=100)return +m[1]
    }
    return null
  }
  const week=used(free), bonus=used(rest)
  const reset=free.find(s=>/重置|reset/i.test(s))?.replace(/^.*?(?:重置时间|重置|到期|有效期|resets?(?: on)?|expires?)\s*[:：]?\s*/i,'').slice(0,45)||''
  const balance=rest.join(' ').match(/剩[余餘]\s*([^）)\n]{1,28})|([\d,\.]+\s*[KMBT]?\s*tokens?)\s*(?:remaining|left)/i)
  if(week==null&&bonus==null)return null
  const bonusReset=rest.find(s=>/重置|reset|到期|有效期|expires/i.test(s))?.replace(/^.*?(?:重置时间|重置|到期|有效期|resets?(?: on)?|expires?)\s*[:：]?\s*/i,'').slice(0,45)||''
  return {week,bonus,reset,bonusReset,balance:(balance?.[1]||balance?.[2]||'').trim()}
}
function exhausted(text){
  if(!text||text.length>480||/即将|快要|接近|还剩|还可以|almost|nearly|may have|about to/i.test(text))return false
  return /(?:视频生成|生成视频|视频制作|video generation|video creation|generat(?:e|ing) videos?).{0,36}(?:已用完|已用尽|已耗尽|不足以|已达上限|已达到.{0,8}上限|limit (?:has been )?reached|quota exhausted)|(?:已用完|已用尽|已耗尽|已达到|已达).{0,22}(?:视频生成|生成视频|视频制作).{0,16}(?:限制|上限|次数|额度|配额)|(?:reached|hit|used up|out of).{0,38}(?:video generation|video creation|video credits|video limit)|(?:无法再生成视频|不能再生成视频|can't generate more videos)/i.test(text)
}
function video(old,action,at,now=Date.now()){
  if(!Number.isSafeInteger(at)||at>now+1000||at<=0)throw Error()
  const {capacity,seen=[],seconds=0,cycle}=old||{}
  const base={capacity,seen}
  if(action==='clear')return {seen}
  if(action==='confirm')return {...base,confirmed:at}
  if(action==='fresh')return {...base,cycle:at,seconds:0}
  if(action==='auto'&&old?.start)return old
  if(!['auto','manual'].includes(action))throw Error()
  if(cycle&&cycle<at&&seconds>0&&!old?.start)base.capacity=seconds
  return {...base,seconds,start:at,due:at+WEEK,source:action}
}
function result(old,event,now=Date.now()){
  if(!event||event.source!=='generated'||event.state!=='completed'||!event.live||
     !Number.isFinite(event.seconds)||event.seconds<=0||!Number.isSafeInteger(event.time)||
     event.time>now+1000||!event.id||typeof event.id!=='string')return old
  const hash=require('node:crypto').createHash('sha256').update(event.id).digest('hex')
  const seen=old?.seen||[]
  if(seen.includes(hash)||event.time<(old?.cycle||old?.confirmed||0)||old?.start)return old
  return {...old,...(old?.cycle?{}:{confirmed:event.time}),seen:[...seen,hash],seconds:(old?.seconds||0)+event.seconds,last:event.time}
}
function remaining(v,now=Date.now()){
  if(v?.start)return now>=v.due?null:0
  if(!v?.cycle||now>=v.cycle+WEEK)return null
  if(!v.seconds)return 100
  if(!(v.capacity>0))return null
  return Math.max(25,100-25*Math.ceil(4*v.seconds/v.capacity))
}
module.exports={parseUsage,exhausted,video,result,remaining,WEEK}
