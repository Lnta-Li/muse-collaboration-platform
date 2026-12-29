'use strict'
const $=q=>document.querySelector(q), grid=$('#grid'),nav=$('nav')
const icons={
 download:'M12 3v12m-5-5 5 5 5-5M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3',
 external:'M14 4h6v6M20 4 10 14M10 5H5a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1h13a1 1 0 0 0 1-1v-5',
 settings:'M4 7h5m4 0h7M4 17h10m4 0h2 M13 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0 M18 17a2 2 0 1 1-4 0 2 2 0 0 1 4 0',
 key:'M15 13a5 5 0 1 0-4-4L2 18v4h4v-3h3v-3h3z M16 7h.1',
 plus:'M12 5v14M5 12h14',
 refresh:'M20 10a8 8 0 1 0-1 6 M20 4v6h-6',
 edit:'M15 5l4 4M4 20l5-1L21 7l-4-4L5 15Z',
 arrow:'M4 12h15m-6-6 6 6-6 6',
 close:'M6 6l12 12M18 6 6 18',
 check:'M4 12.5 9.5 18 20 6.5'
}

let model,selected,mode=false,busy=false,timer,lastUi=''
const closedTabs=[]
const opened=new Set(),loading=new Set(),cards=new Map(),tabs=new Map(),unread=new Map()
function syncState(){
 if(!model||!selected)return
 const payload={op:'ui',opened:[...opened],activeId:selected,mode,cardSize:grid.dataset.size}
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
  finally{busy=false;queueMicrotask(processActions)}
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
const defaultAlias=a=>!a||a==='主 Muse'||a==='待登录账号'||/^成员\s*[A-Z]$/.test(a)
function name(id){
 const m=member(id)
 if(!defaultAlias(m.alias))return m.alias
 const i=list().findIndex(x=>x.id===id)
 return '成员'+String.fromCharCode(65+(i<0?list().length:i))
}
function accountName(id){
 const s=q(id)
 return s.email||s.name||'待登录账号'
}
const stamp=t=>new Date(t).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false})
function countdown(target,approx=false,now=Date.now()){
 if(!Number.isFinite(target))return '重置时间未知'
 const hours=(target-now)/3600000
 if(hours<=0)return '到期待核实'
 const unit=hours>=24?Math.floor(hours/24)+'天':Math.ceil(hours)+'小时'
 return (approx?'约 ':'')+unit+'后重置'
}
// 周额度重置页面只给日期（如「12月27日」），无时刻时按当天中午约算并标注「约」
function resetTarget(text,observed){
 if(!text)return null
 const s=String(text)
 let m=s.match(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日(?:\s*(\d{1,2})[:：](\d{2}))?/)
 if(!m){const n=s.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*日(?:\s*(\d{1,2})[:：](\d{2}))?/)
   if(n)m=[n[0],null,n[1],n[2],n[3],n[4]]}
 if(m){
   const now=new Date(observed||Date.now()),hasTime=m[4]!=null
   const at=year=>new Date(year,+m[2]-1,+m[3],hasTime?+m[4]:12,hasTime?+m[5]:0).getTime()
   let t=at(m[1]?+m[1]:now.getFullYear())
   if(!m[1]&&now.getMonth()===11&&+m[2]===1)t=at(now.getFullYear()+1)
   return {t,approx:!hasTime}
 }
 const parsed=/\b\d{4}\b/.test(s)?Date.parse(s):NaN
 return Number.isFinite(parsed)?{t:parsed,approx:false}:null
}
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
 }else{
   container.textContent=/^成员[A-Z]$/.test(name(id))?name(id).slice(-1):Array.from(name(id))[0]||'·'
   container.style.setProperty('--tone',String((list().findIndex(m=>m.id===id)*73+221)%360))
 }
 container.title=s.avatarFailures?'头像同步失败，稍后重试':s.avatar?'Muse 头像':'等待同步头像'
}
async function closeTab(id){
 await call('close',{id});opened.delete(id)
 closedTabs.push(id)
 if(closedTabs.length>20)closedTabs.shift()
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
     n.oncontextmenu=e=>{e.preventDefault();call('memberMenu',{id}).catch(()=>{})}
     node(b,'i','','avatar');node(b,'span');node(b,'i','','badge')
     if(!member(id).main)btn(n,'关闭标签',()=>closeTab(id),'close')
     tabs.set(id,n)
   }
   const b=n.firstChild
   n.classList.toggle('chosen',selected===id&&!mode)
   b.setAttribute('aria-pressed',String(selected===id&&!mode))
   const u=unread.get(id)
   b.title=name(id)+' · '+accountName(id)+' · '+status(id)[0]+(u?' · 有新消息':'')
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
 if(typeof paintDownloadBadge==='function')paintDownloadBadge()
 $('#center').title=mode?'返回工作区 · Esc':'协作中心 · Ctrl+Shift+A'
 $('#reload').title=mode?'刷新全部额度':'刷新当前页面 · F5'
 syncState()
}
nav.onwheel=e=>{if(e.deltaY){e.preventDefault();nav.scrollLeft+=e.deltaY}}
const findBox=$('#pageFind'),query=$('#pageFind input'),match=$('#pageFind small')
function findPage(next=false,forward=true,close=false){
 if(close){findBox.hidden=true;query.value=''}
 if(!query.value)match.textContent=''
 return call('findPage',{id:selected,text:query.value,next,forward,close}).catch(()=>{})
}
query.oninput=()=>findPage()
query.onkeydown=e=>{
 if(e.key==='Escape')findPage(false,true,true)
 if(e.key==='Enter')findPage(true,!e.shiftKey)
}
const [prevMatch,nextMatch,stopFind]=findBox.querySelectorAll('button')
prevMatch.onclick=()=>findPage(true,false)
nextMatch.onclick=()=>findPage(true)
stopFind.onclick=()=>findPage(false,true,true)
async function show(id,auth){
 findBox.hidden=true;query.value='';match.textContent=''
 const sp=$('#settingsPage');if(sp)sp.hidden=true;const cs=$('main section');if(cs)cs.hidden=false
 unread.delete(id)
 await call(auth?'signin':'select',{id,...auth})
 selected=id;opened.add(id);mode=false;$('main').hidden=true;drawTabs()
 tabs.get(id).scrollIntoView({inline:'nearest'})
}
async function center(){
 findBox.hidden=true;query.value='';match.textContent=''
 const sp=$('#settingsPage');if(sp)sp.hidden=true;const cs=$('main section');if(cs)cs.hidden=false
 await call('center')
 mode=true;$('main').hidden=false;drawTabs();render()
}
function metric(box,label,cls,id){
 const area=node(box,'div','','metric '+cls)
 const track=node(area,'div','','track')
 const svg=document.createElementNS('http://www.w3.org/2000/svg','svg')
 svg.setAttribute('viewBox','0 0 100 100')
 svg.setAttribute('aria-hidden','true')
 const circle=()=>{
   const c=document.createElementNS(svg.namespaceURI,'circle')
   for(const [k,v] of Object.entries({cx:50,cy:50,r:45,pathLength:100}))c.setAttribute(k,v)
   svg.append(c);return c
 }
 circle()
 const bar=circle()
 track.append(svg)
 const value=node(track,'b'),num=node(value,'span'),hint=node(value,'em')
 const row=node(area,'div','','category')
 node(row,'span',label)
 const edit=cls==='video'?btn(area,'校正视频记录',()=>editVideo(id),'edit'):null
 const detail=node(area,'small')
 track.setAttribute('role','progressbar');track.setAttribute('aria-label',label+'剩余')
 return (percent,source,description,tooltip='',stale=false)=>{
   const known=Number.isFinite(percent)
   hint.textContent=source
   num.textContent=known?String(percent):'未知'
   if(known)node(num,'sup','%')
   bar.style.stroke=known&&percent>0?quotaColor(percent):'none'
   area.classList.toggle('stale',stale)
   track.classList.toggle('unknown',!known)
   if(known)track.setAttribute('aria-valuenow',percent)
   else track.removeAttribute('aria-valuenow')
   track.setAttribute('aria-valuetext',[source,num.textContent,description].filter(Boolean).join(' '))
   bar.style.strokeDasharray=Math.max(0,Math.min(100,percent||0))+' 100'
   bar.style.visibility=known&&percent>0?'visible':'hidden'
   track.classList.toggle('decimal',num.textContent.length>4)
   detail.textContent=description
   area.title=[description,tooltip].filter(Boolean).join(' · ')
   if(edit)edit.title=area.title
 }
}
// Interpolate between deliberately muted stops without sweeping through neon yellow.
const quotaPalette=[
 [222,76,83],[230,112,73],[226,149,55],[106,173,114],[27,166,123]
]
function quotaColor(percent){
 const step=Math.min(100,Math.max(0,percent))/25
 const index=Math.min(3,Math.floor(step)),fraction=step-index
 const rgb=quotaPalette[index].map((v,i)=>Math.round(v+(quotaPalette[index+1][i]-v)*fraction))
 return 'rgb('+rgb.join(', ')+')'
}
function resetLabel(text,at){
 const target=resetTarget(text,at)
 return target?countdown(target.t,target.approx):'重置时间未知'
}
function buildCard(id){
 const art=node(grid,'article'),head=node(art,'div','','identity')
 art.oncontextmenu=e=>{e.preventDefault();call('memberMenu',{id}).catch(()=>{})}
 const pic=node(head,'div','','avatar'),text=node(head,'div','','idtext')
 const line=node(text,'div','','nameLine'),title=node(line,'h2')
 // 备注名编辑:悬浮用户名区显示铅笔,点击变对勾+输入框,点对勾保存(卡片不再有设置入口)。
 const nameInput=node(line,'input','','nameInput');nameInput.hidden=true;nameInput.maxLength=48
 nameInput.setAttribute('aria-label','备注名')
 let editingName=false
 const nameBtn=node(line,'button','','nameEdit');nameBtn.type='button'
 const paintNameBtn=()=>{nameBtn.replaceChildren();icon(nameBtn,editingName?'check':'edit',14)
   nameBtn.title=editingName?'保存备注名':'修改备注名';nameBtn.setAttribute('aria-label',nameBtn.title)
   nameBtn.classList.toggle('editing',editingName)}
 paintNameBtn()
 nameBtn.onclick=()=>run(async()=>{
   if(!editingName){
     editingName=true;title.hidden=true;nameInput.hidden=false
     nameInput.value=defaultAlias(member(id).alias)?'':member(id).alias
     nameInput.placeholder='默认：'+name(id);paintNameBtn();nameInput.focus();nameInput.select();return
   }
   const alias=nameInput.value.trim()||(member(id).main?'主 Muse':'待登录账号')
   await call('rename',{id,alias})
   editingName=false;title.hidden=false;nameInput.hidden=true;paintNameBtn();await reloadModel()
 })
 const cancelNameEdit=()=>{editingName=false;title.hidden=false;nameInput.hidden=true;paintNameBtn()}
 // 失焦/点击输入框以外区域默认取消编辑(不保存);只有点对勾(或回车)才保存。
 // 点对勾时 mousedown 先于 blur 触发,用标记区分,避免保存被误判为取消。
 let nameBtnPressed=false
 nameBtn.addEventListener('mousedown',()=>{if(editingName)nameBtnPressed=true})
 nameInput.addEventListener('blur',()=>{
   if(!editingName)return
   if(nameBtnPressed){nameBtnPressed=false;return}
   cancelNameEdit()
 })
 nameInput.onkeydown=e=>{
   if(e.key==='Enter'){e.preventDefault();nameBtn.click()}
   if(e.key==='Escape')cancelNameEdit()
 }
 if(member(id).main)node(line,'span','主账号','primaryLabel')
 const subtitle=node(text,'small'),badge=node(head,'span','','badge')
 const metrics=node(art,'div','','metrics')
 const week=metric(metrics,'本周','week',id),extra=metric(metrics,'额外','bonus',id),film=metric(metrics,'视频','video',id)
 const meta=node(art,'div','','meta')
 const refresh=btn(meta,'刷新额度',()=>call('refresh',{id}),'refresh')
 const time=node(meta,'span')
 btn(meta,'打开',()=>show(id)).className='open'
 return {art,paint(){
   const s=q(id),v=s.video||{},now=Date.now()
   const [label,color]=status(id)
   avatar(pic,id);title.textContent=title.title=name(id)
   subtitle.textContent=subtitle.title=accountName(id)+(s.avatarFailures?' · 头像待重试':'')
   badge.textContent=unread.get(id)?'新消息':label
   badge.className='badge '+(unread.get(id)?'new':color)
   const stale=s.state!=='已登录'||!s.at||now-s.at>(s.interval||600000)+120000
   const observed=(key,draw,detail,tooltip)=>{
     const used=s[key],old=stale||s[key+'At']<s.at
     const percent=Number.isFinite(used)?Math.round((100-used)*100)/100:null
     draw(percent,percent==null?'':old?'上次':'',percent==null?'':detail,[tooltip,s[key+'At']?'读取于 '+stamp(s[key+'At']):''].filter(Boolean).join(' · '),old&&percent!=null)
   }
   observed('week',week,resetLabel(s.reset,s.weekAt||s.at),'免费周额度')
   const bonusReset=resetLabel(s.bonusReset,s.bonusAt||s.at)
   observed('bonus',extra,bonusReset==='重置时间未知'&&s.balance?s.balance:bonusReset,['额外使用额度',s.balance,bonusReset].filter(Boolean).join(' · '))
   const due=v.due||v.cycle&&v.cycle+604800000
   const expired=due&&now>=due
   const pct=expired?null:v.percent
   const origin=pct===0?(v.source==='auto'?'提示耗尽':'手动耗尽'):pct===100?'已确认':pct!=null?'估算':''
   const info=expired?'到期待核实':v.seconds&&!v.start&&!v.capacity?'观测 '+Math.round(v.seconds)+' 秒 · 待校准':due?countdown(due,true):v.confirmed?'可用，余量未知':'待校准'
   film(pct,origin,info,[due?'按视频周期估算':'',v.seconds?'累计观测 '+Math.round(v.seconds)+' 秒':'','点击视频环校正记录'].filter(Boolean).join(' · '),!!expired)
   time.textContent=loading.has(id)?'正在刷新':s.at?(stale?'上次 ':'更新 ')+new Date(s.at).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'}):'未同步'
   time.title=s.at?stamp(s.at):'尚无读数'
   refresh.disabled=loading.has(id)
   refresh.classList.toggle('spinning',refresh.disabled)
 }}
}
const sizes=[...document.querySelectorAll('[data-size-option]')]
function applySize(size){
 grid.dataset.size=sizes.some(b=>b.dataset.sizeOption===size)?size:'medium'
 for(const b of sizes)b.setAttribute('aria-pressed',String(b.dataset.sizeOption===grid.dataset.size))
}
for(const b of sizes)b.onclick=()=>{applySize(b.dataset.sizeOption);syncState()}
let scope='all'
const filters=[...document.querySelectorAll('[data-scope]')]
for(const f of filters)f.onclick=()=>{
 scope=f.dataset.scope
 for(const button of filters)button.setAttribute('aria-pressed',String(button===f))
 filterCards()
}
function filterCards(){
 const search=$('#filter').value.trim().toLowerCase()
 let count=0
 const totals={unread:0,attention:0}
 for(const [id,c] of cards){
   const s=q(id)
   const flags={all:true,unread:!!unread.get(id),attention:!!s.state&&(status(id)[1]==='warning'||s.week>=85||s.video?.percent===0)}
   if(flags.unread)totals.unread++
   if(flags.attention)totals.attention++
   c.art.hidden=!flags[scope]||!!search&&![name(id),accountName(id)].some(t=>t.toLowerCase().includes(search))
   if(!c.art.hidden)count++
 }
 filters[1].textContent='未读'+(totals.unread?' '+totals.unread:'')
 filters[2].textContent='待处理'+(totals.attention?' '+totals.attention:'')
 $('#empty').hidden=!!count
}
function render(changed){
 if(!mode)return
 $('#total').textContent=list().length
 $('#sync').textContent=loading.size?'正在刷新 '+loading.size+' 个账号':''
 $('#create').disabled=list().length>=10
 for(const [id,c] of cards)if(!member(id)||member(id).hidden){c.art.remove();cards.delete(id)}
 for(const m of list()){
   if(!cards.has(m.id))cards.set(m.id,buildCard(m.id))
   if(!changed||changed===m.id)cards.get(m.id).paint()
 }
 filterCards()
}
async function reloadModel(){
 model=await call('accounts')
 loading.clear()
 for(const id of model.loading)loading.add(id)
 drawTabs();render()
}
let flashTimer
function flash(text){
 if(mode)return notice(text)
 clearTimeout(flashTimer)
 $('#loginStatus').textContent=text
 flashTimer=setTimeout(()=>$('#loginStatus').textContent='',4500)
}
function trigger(k){
 if($('dialog').open||!model)return
 run(async()=>{
   if(k==='reopen'){
     while(closedTabs.length){
       const id=closedTabs.pop()
       if(!opened.has(id)&&member(id)&&!member(id).hidden)return show(id)
     }
     return flash('没有最近关闭的标签')
   }
   if(k==='center')return mode?show(selected):center()
   if(k==='reload')return mode?call('refresh'):call('reload')
   if(k==='downloads'){
     // 顶栏/中心下载按钮与 Ctrl J:弹浏览器式下载面板(当前成员),不再打开设置模态。
     if(typeof markDownloadsSeen==='function')markDownloadsSeen(selected)
     const btnEl=mode?$('#downloads'):$('#downloadBadge')
     const r=btnEl.getBoundingClientRect()
     return call('downloadPanel',{id:selected,anchor:r.width?{right:r.right,bottom:r.bottom}:null})
   }
   if(k==='downloadSettings'){if(!mode)await center();return openSettings('download')}
   if(k==='add'||k==='settings'){if(!mode)await center();return k==='add'?addAccount():settings()}
   const ids=[...opened]
   await show(ids[(ids.indexOf(selected)+(k==='next'?1:-1)+ids.length)%ids.length])
 })
}
async function prepareDialog(){
 if(mode)return
 const back=selected
 await center()
 $('dialog').addEventListener('close',()=>{
   if(mode&&!pendingActions.length&&back===selected&&opened.has(back))pendingActions.push({id:back,op:'activate'})
 },{once:true})
}
const pendingActions=[]
function processActions(){
 if(!pendingActions.length||!model||$('dialog').open||busy)return
 const {id,op}=pendingActions.shift()
 if(!member(id)||member(id).hidden)return processActions()
 run(async()=>{
   if(op==='password'){
     await prepareDialog()
     await entry(id,true)
   }else if(op==='close')await closeTab(id)
   else await show(id)
 })
}
$('dialog').addEventListener('close',()=>setTimeout(processActions,0))
function applyThemeAttr(t){if(t==='light'||t==='dark')document.documentElement.dataset.theme=t;else if(t==='system')delete document.documentElement.dataset.theme}
// 更新蓝点:设置按钮 + 设置内「关于」;点开关于/检查更新后主进程消点并推送
function paintUpdateDots(){
 const dot=!!(window.__updateState&&window.__updateState.dot)
 const sb=$('#settings')
 if(sb){let d=sb.querySelector('.updateDot')
  if(!d){d=document.createElement('span');d.className='updateDot';sb.append(d)}
  d.hidden=!dot;sb.classList.toggle('hasUpdateDot',dot)}
 for(const d of document.querySelectorAll('.settingsNavItem .updateDot'))d.hidden=!dot
}
desk.status((id,data)=>{
 if(data.theme)applyThemeAttr(data.theme)
 if(data.appVersion){$('#appVersion').textContent='V'+String(data.appVersion).replace(/^V/,'');return}
 if(data.update){window.__updateState=data.update;paintUpdateDots();return}
 if(!model)return
 if(data.find&&id===selected&&!mode){findBox.hidden=false;query.focus();query.select();return}
 if(data.found&&id===selected){match.textContent=data.found.count?data.found.current+'/'+data.found.count:'无结果';return}
 if(data.activate||data.closeTab||data.passwordChanged){
   pendingActions.push({id,op:data.passwordChanged?'password':data.closeTab?'close':'activate'})
   return processActions()
 }
 if(data.downloads)paintDownloads(data.downloads)
 if(data.downloadEvent){
   const message={started:'正在下载',completed:'下载完成',cancelled:'已取消下载',interrupted:'下载失败'}[data.downloadEvent]
   if(message)flash(message+' · Ctrl J')
 }
 if(data.zoom)flash('缩放 '+data.zoom+'%')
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
 if(data.error){if(mode||id===selected||!id)flash(data.error);return}
 if(data.unread!==undefined){if(data.unread)unread.set(id,data.unread);else unread.delete(id)}
 if(data.snapshot)model.snapshots[id]=data.snapshot
 if(data.scanning)loading.add(id)
 if(data.scanning===false)loading.delete(id)
 drawTabs();render(id)
})
$('#filter').oninput=filterCards
for(const name of ['downloads','downloadBadge'])icon($('#'+name),'download',18)
$('#downloadBadge').onclick=()=>trigger('downloads')
for(const k of ['center','reload','add','settings','downloads'])$('#'+k).onclick=()=>trigger(k)
$('#create').onclick=()=>run(addDirect)
icon($('#reload'),'refresh');icon($('#add'),'plus',19);icon($('#create'),'plus');icon($('#settings'),'settings',18)
document.addEventListener('keydown',e=>{
 if($('dialog').open||!mode)return
 if(e.ctrlKey&&e.code==='KeyF'){e.preventDefault();$('#filter').focus();$('#filter').select()}
 if(e.key==='Escape'){
   if(!$('#settingsPage').hidden){closeSettings();e.preventDefault()}
   else if($('#filter').value||scope!=='all'){$('#filter').value='';filters[0].click();e.preventDefault()}
   else trigger('center')
 }
})
setInterval(()=>{if(model&&mode)render()},60000)
run(async()=>{
 try{const v=await call('version');if(v?.version)$('#appVersion').textContent='V'+String(v.version).replace(/^V/,'')}catch{}
 model=await call('accounts')
 try{const ds=await call('downloads');if(typeof paintDownloads==='function')paintDownloads(ds)}catch{}
 const saved=model.ui||{}
 applySize(saved.cardSize);applyThemeAttr(saved.theme)
 const restored=(saved.opened||[]).filter(id=>member(id)&&!member(id).hidden)
 if(restored.length){
   for(const id of restored.includes(mainId())?restored:[mainId(),...restored])opened.add(id)
   selected=opened.has(saved.activeId)?saved.activeId:mainId()
   if(saved.mode){await center();return}
 }else{
   selected=mainId()
   for(const m of list().slice(0,2))opened.add(m.id)
 }
 await show(selected)
})
