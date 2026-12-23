'use strict'
const $=q=>document.querySelector(q), grid=$('#grid'),nav=$('nav')
const icons={
 settings:'M4 7h5m4 0h7M4 17h10m4 0h2 M13 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0 M18 17a2 2 0 1 1-4 0 2 2 0 0 1 4 0',
 key:'M15 13a5 5 0 1 0-4-4L2 18v4h4v-3h3v-3h3z M16 7h.1',
 plus:'M12 5v14M5 12h14',
 refresh:'M20 10a8 8 0 1 0-1 6 M20 4v6h-6',
 edit:'M15 5l4 4M4 20l5-1L21 7l-4-4L5 15Z',
 film:'M3 6h12v12H3z M15 10l6-3v10l-6-3',
 arrow:'M4 12h15m-6-6 6 6-6 6',
 close:'M6 6l12 12M18 6 6 18'
}

let model,selected,mode=false,busy=false,timer,lastUi=''
const opened=new Set(),loading=new Set(),cards=new Map(),tabs=new Map(),unread=new Map()
function syncState(){
 if(!model||!selected)return
 const payload={op:'ui',opened:[...opened],activeId:selected,mode}
 const key=JSON.stringify(payload)
 if(key===lastUi)return
 lastUi=key
 desk.command(payload).catch(()=>{lastUi=''})
}
function node(p,tag,t='',cls=''){
  const n=document.createElement(tag);n.className=cls;n.textContent=t;p.append(n);return n
}
function icon(n,k,w=17){
  n.insertAdjacentHTML('afterbegin','<svg width="'+w+'" height="'+w+'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="'+icons[k]+'"/></svg>')
}
function btn(p,label,fn,k){
  const n=node(p,'button',k?'':label,k?'icon':'')
  if(k){icon(n,k);n.title=label;n.setAttribute('aria-label',label)}
  n.onclick=()=>run(fn);return n
}
function notice(s){
  clearTimeout(timer);$('#notice').textContent=s
  timer=setTimeout(()=>$('#notice').textContent='',4000)
}
async function run(fn){
  if(busy)return
  busy=true
  try{await fn()}catch{notice('操作未完成，请稍后重试')}
  finally{busy=false}
}
async function call(op,fields={}){
  const result=await desk.command({op,...fields})
  if(result?.error)throw Error()
  return result
}

const q=id=>model.snapshots[id]||{}
const member=id=>model.members.find(m=>m.id===id)
const list=()=>model.members.filter(m=>!m.hidden)
const mainId=()=>model.members.find(m=>m.main).id
function name(id){
 const m=member(id)
 return q(id).name||(m.alias==='成员 '+m.code?'待登录账号':m.alias)
}
const stamp=t=>new Date(t).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false})
function status(id){
 const s=q(id)
 if(loading.has(id))return ['刷新中','']
 if(s.state==='已登录'&&Date.now()-s.at<=(s.interval||600000)+120000)return ['已登录','online']
 if(s.state)return [s.state==='已登录'?'已过时':s.state,'warning']
 return ['待检查','']
}
function avatar(container,id){
 const s=q(id)
 if(s.avatar&&s.avatar.startsWith('data:image/png;base64,')){
   if(container.firstElementChild?.src!==s.avatar){
     const img=new Image();img.alt='';img.src=s.avatar;container.replaceChildren(img)
   }
 }else container.textContent=Array.from(name(id))[0]||'·'
 container.title=s.avatarFailures?'头像同步失败，稍后重试':s.avatar?'Muse 头像':'等待同步头像'
}
async function closeTab(id){
 await call('close',{id});opened.delete(id)
 if(selected===id){selected=mainId();if(!mode)return show(selected)}
 drawTabs()
}
function drawTabs(){
 for(const [id,n] of tabs)if(!opened.has(id)){n.remove();tabs.delete(id)}
 for(const id of opened){
   let n=tabs.get(id)
   if(!n){
     n=node(nav,'div','','tab')
     const b=btn(n,'',()=>show(id))
     node(b,'i','','avatar');node(b,'span');node(b,'i','','badge')
     if(!member(id).main)btn(n,'关闭标签',()=>closeTab(id),'close')
     tabs.set(id,n)
   }
   const b=n.firstChild
   n.classList.toggle('chosen',selected===id&&!mode)
   b.setAttribute('aria-pressed',String(selected===id&&!mode))
   const u=unread.get(id)
   b.title=name(id)+' · '+status(id)[0]+(u?' · 有新消息':'')
   b.children[1].textContent=name(id)
   const badge=b.children[2]
   badge.hidden=!u
   badge.textContent=typeof u==='number'&&u>0?String(u):''
   badge.classList.toggle('dot',!(typeof u==='number'&&u>0))
   avatar(b.firstChild,id)
   if(!member(id).main)n.lastChild.setAttribute('aria-label','关闭 '+name(id))
 }
 $('#center').classList.toggle('on',mode)
 $('#center').setAttribute('aria-pressed',String(mode))
 $('#add').hidden=mode
 $('#center').title=mode?'返回工作区 · Esc':'协作中心 · Ctrl+Shift+A'
 $('#reload').title=mode?'刷新全部额度':'刷新当前页面 · F5'
 syncState()
}
nav.onwheel=e=>{if(e.deltaY){e.preventDefault();nav.scrollLeft+=e.deltaY}}
async function show(id,auth){
 unread.delete(id)
 await call(auth?'signin':'select',{id,...auth})
 selected=id;opened.add(id);mode=false;$('main').hidden=true;drawTabs()
 tabs.get(id).scrollIntoView({inline:'nearest'})
}
async function center(){
 await call('center')
 mode=true;$('main').hidden=false;drawTabs();render()
}
function metric(box,label,cls,id){
 const area=node(box,'div','','metric '+cls),row=node(area,'div','','row')
 node(row,'span',label)
 if(cls==='video')btn(row,'校正视频记录',()=>editVideo(id),'edit')
 const value=node(row,'b'),hint=node(value,'em'),num=node(value,'span')
 const track=node(area,'div','','track'),bar=node(track,'i'),info=node(area,'small')
 track.setAttribute('role','progressbar');track.setAttribute('aria-label',label+'剩余')
 return (percent,source,detail,stale=false)=>{
   const known=Number.isFinite(percent),usable=typeof percent==='string'
   hint.textContent=source
   num.textContent=known?percent+'%':typeof percent==='string'?percent:'未知'
   area.classList.toggle('low',known&&percent<=15)
   track.classList.toggle('unknown',!known&&!usable)
   track.classList.toggle('usable',usable)
   if(known)track.setAttribute('aria-valuenow',percent)
   else track.removeAttribute('aria-valuenow')
   track.setAttribute('aria-valuetext',source+' '+num.textContent)
   bar.style.width=(known?percent:usable?100:0)+'%'
   info.textContent=detail;info.title=detail
   info.classList.toggle('stale',stale)
 }
}
function buildCard(id){
 const art=node(grid,'article'),head=node(art,'div','','identity')
 const pic=node(head,'div','','avatar'),text=node(head,'div','','idtext')
 const title=node(text,'h2'),subtitle=node(text,'small'),badge=node(head,'span','','badge')
 const week=metric(art,'免费周额度','week',id),extra=metric(art,'额外使用额度','bonus',id),film=metric(art,'视频生成','video',id)
 const meta=node(art,'div','','meta'),time=node(meta,'span')
 btn(meta,'账号设置',()=>editAccount(id),'edit')
 btn(meta,'安全箱登录',()=>savedLogin(id),'key')
 const refresh=btn(meta,'刷新额度',()=>call('refresh',{id}),'refresh')
 btn(meta,'打开',()=>show(id)).className='open'
 return {art,paint(){
   const m=member(id),s=q(id),v=s.video||{},now=Date.now()
   const [label,color]=status(id)
   avatar(pic,id);title.textContent=title.title=name(id)
   const remark=m.alias===name(id)||m.alias==='主 Muse'||m.alias==='成员 '+m.code?'':' · '+m.alias
   subtitle.textContent=subtitle.title=(m.main?'主账号':'成员')+remark+(s.avatarFailures?' · 头像待重试':'')
   badge.textContent=label;badge.className='badge '+color
   const stale=s.state!=='已登录'||now-s.at>(s.interval||600000)+120000
   const observed=(key,draw,detail)=>{
     const used=s[key],old=stale||s[key+'At']<s.at
     const percent=Number.isFinite(used)?Math.round((100-used)*100)/100:null
     draw(percent,percent==null?'':old?'上次剩余':'剩余',detail+(old&&s[key+'At']?' · '+stamp(s[key+'At']):''),old)
   }
   observed('week',week,'重置 · '+(s.reset||'未知'))
   observed('bonus',extra,'重置 · '+(s.bonusReset||'未知')+(s.balance?'   /   剩余 '+s.balance:''))
   const expired=v.due&&now>=v.due||v.cycle&&now>=v.cycle+604800000
   const pct=expired?null:v.percent
   const due=v.due||v.cycle&&v.cycle+604800000
   const usable=!expired&&!v.start&&(v.seconds>0||v.confirmed&&now<v.confirmed+604800000||s.state==='已登录'&&Number.isFinite(s.week))
   const origin=pct===0?(v.source==='auto'?'提示耗尽':'手动耗尽'):pct===100?'已确认剩余':pct!=null?'估算剩余':usable?'未校准':''
   const info=expired?'到期待核实':v.start?'已耗尽':v.seconds?'观测 '+Math.round(v.seconds)+' 秒'+(!v.capacity?' · 待校准':''):v.confirmed?'生成成功确认可用，余量未知':usable?'未观测到耗尽，生成或耗尽后自动校准':''
   film(pct!=null?pct:usable?'可用':null,origin,'重置 · '+(due?'预计 '+stamp(due):'未知')+(info?'   /   '+info:''),!!expired)
   time.textContent=s.at?(stale?'上次 ':'更新 ')+stamp(s.at):'尚无读数'
   refresh.disabled=loading.has(id)
 }}
}
function render(changed){
 if(!mode)return
 $('#total').textContent=list().length
 $('#sync').textContent=loading.size?'正在刷新 '+loading.size+' 个账号':''
 $('#create').disabled=list().length>=10
 $('#restore').hidden=!model.members.some(m=>m.hidden)
 for(const [id,c] of cards)if(!member(id)||member(id).hidden){c.art.remove();cards.delete(id)}
 for(const m of list()){
   if(!cards.has(m.id))cards.set(m.id,buildCard(m.id))
   if(!changed||changed===m.id)cards.get(m.id).paint()
 }
}
async function reloadModel(){
 model=await call('accounts')
 loading.clear()
 for(const id of model.loading)loading.add(id)
 drawTabs();render()
}
function trigger(k){
 if($('dialog').open||!model)return
 run(async()=>{
   if(k==='center')return mode?show(selected):center()
   if(k==='reload')return mode?call('refresh'):call('reload')
   if(k==='add'||k==='settings'){if(!mode)await center();return k==='add'?addAccount():settings()}
   const ids=[...opened]
   await show(ids[(ids.indexOf(selected)+(k==='next'?1:-1)+ids.length)%ids.length])
 })
}
desk.status((id,data)=>{
 if(!model)return
 if(data.focus)return trigger(data.focus)
 if(data.login){
   if(id===selected){
     const message=$('#loginStatus')
     message.textContent=({submitted:'已提交，请核对登录结果',signed:'已登录，保留当前会话',cancel:'已取消登录'})[data.login]||'请在官方页面继续登录'
     clearTimeout(message.timer)
     message.timer=setTimeout(()=>message.textContent='',8000)
   }
   return
 }
 if(data.error){if(mode)notice(data.error);else if(id===selected)$('#reload').title=data.error;return}
 if(data.unread!==undefined){if(data.unread)unread.set(id,data.unread);else unread.delete(id)}
 if(data.snapshot)model.snapshots[id]=data.snapshot
 if(data.scanning)loading.add(id)
 if(data.scanning===false)loading.delete(id)
 drawTabs();render(id)
})
for(const k of ['center','reload','add','settings'])$('#'+k).onclick=()=>trigger(k)
$('#create').onclick=()=>run(addDirect)
$('#restore').onclick=()=>run(restore)
icon($('#reload'),'refresh');icon($('#add'),'plus',19);icon($('#create'),'plus');icon($('#settings'),'settings',18)
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&mode&&!$('dialog').open)trigger('center')})
setInterval(()=>{if(model&&mode)render()},60000)
run(async()=>{
 model=await call('accounts')
 const saved=model.ui||{}
 const restored=(saved.opened||[]).filter(id=>member(id)&&!member(id).hidden)
 if(restored.length){
   for(const id of restored)opened.add(id)
   if(!opened.has(mainId()))opened.add(mainId())
   selected=opened.has(saved.activeId)?saved.activeId:mainId()
   if(saved.mode){await center();return}
 }else{
   selected=mainId()
   for(const m of list().slice(0,2))opened.add(m.id)
 }
 await show(selected)
})
