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
// ChatGPT wham/usage:rate_limit.primary_window=5小时(18000s),
// secondary_window=周(604800s),按 limit_window_seconds 分类,不靠位置。
function parseWham(data){
  const rl=data&&data.rate_limit
  if(!rl)return null
  const out={}
  for(const w of [rl.primary_window,rl.secondary_window]){
    if(!w||!Number.isFinite(w.used_percent))continue
    const used=Math.max(0,Math.min(100,w.used_percent))
    const resetAt=Number.isFinite(w.reset_at)?w.reset_at*1000:null
    if(w.limit_window_seconds===18000){out.fiveHour=used;out.fiveResetAt=resetAt}
    else if(w.limit_window_seconds===604800){out.week=used;out.weekResetAt=resetAt}
  }
  if(out.fiveHour==null&&rl.primary_window&&Number.isFinite(rl.primary_window.used_percent)){
    out.fiveHour=Math.max(0,Math.min(100,rl.primary_window.used_percent))
    out.fiveResetAt=Number.isFinite(rl.primary_window.reset_at)?rl.primary_window.reset_at*1000:null
  }
  if(out.week==null&&rl.secondary_window&&Number.isFinite(rl.secondary_window.used_percent)){
    out.week=Math.max(0,Math.min(100,rl.secondary_window.used_percent))
    out.weekResetAt=Number.isFinite(rl.secondary_window.reset_at)?rl.secondary_window.reset_at*1000:null
  }
  return out.fiveHour==null&&out.week==null?null:out
}
// Gemini gemini.google.com/usage 页面文本:
// Current usage: 0% used · Resets at 4:22 p.m.
// Weekly limit: 6% used · Resets November 16 at 7:22 a.m.
// 中文:当前使用量/每周限额,已使用 x%,重置时间...
function parseGeminiUsage(text){
  if(!text)return null
  const s=String(text)
  const grab=(labels)=>{
    for(const label of labels){
      const i=s.toLowerCase().indexOf(label.toLowerCase())
      if(i<0)continue
      const seg=s.slice(i,i+220)
      const m=seg.match(/(\d+(?:\.\d+)?)\s*%/)
      if(!m)continue
      const r=seg.match(/(?:resets?(?:\s+at|\s+on)?|重置(?:时间)?(?:为|于|:|：)?)\s*([^\n·|]{1,48})/i)
      return {used:Math.max(0,Math.min(100,+m[1])),reset:r?r[1].trim():''}
    }
    return null
  }
  const five=grab(['Current usage','当前使用量','当前用量','5-hour','5 小时','5小时'])
  const week=grab(['Weekly limit','每周限额','每周限制','周限额','Weekly usage'])
  if(!five&&!week)return null
  const out={}
  if(five){out.fiveHour=five.used;out.fiveReset=five.reset}
  if(week){out.week=week.used;out.reset=week.reset}
  return out
}
module.exports.parseWham=parseWham
module.exports.parseGeminiUsage=parseGeminiUsage
