'use strict'
const $=q=>document.querySelector(q)
const icons={
 back:'M20.2 12H6.4M11.6 5.8 5.4 12l6.2 6.2',forward:'M3.8 12h13.8M12.4 5.8l6.2 6.2-6.2 6.2',
 reload:'M19.6 12.2a7.6 7.6 0 1 1-2.3-5.4M19.8 3.6v4.8h-4.8',stop:'M6.5 6.5l11 11M17.5 6.5l-11 11',
 home:'M4.2 11.4 12 4.2l7.8 7.2M6.4 9.6V19.8h11.2V9.6',
 plus:'M12 5.2v13.6M5.2 12h13.6',close:'M6.4 6.4l11.2 11.2M17.6 6.4 6.4 17.6',
 history:'M4.8 5A9 9 0 1 1 3.4 13.2M3.6 4.6v4.2h4.2M12 8.2v4.2l3 1.9',
 star:'M12 3.9l2.35 4.95 5.45.68-4 3.75 1.03 5.38L12 16.05l-4.83 2.61L8.2 13.28l-4-3.75 5.45-.68Z',
 download:'M12 3.8v10.6M7 10.2l5 5 5-5M4.6 19.6h14.8',
 menu:'',
 lock:'M7.2 11V8.2a4.8 4.8 0 0 1 9.6 0V11M5.6 11h12.8v9.2H5.6ZM12 15.1v2',
 globe:'M12 3.6a8.4 8.4 0 1 0 0 16.8 8.4 8.4 0 0 0 0-16.8M3.6 12h16.8M12 3.6c2.45 2.35 3.7 5.1 3.7 8.4s-1.25 6.05-3.7 8.4c-2.45-2.35-3.7-5.1-3.7-8.4S9.55 5.95 12 3.6Z',
 search:'M10.9 4.6a6.3 6.3 0 1 0 0 12.6 6.3 6.3 0 0 0 0-12.6M19.8 19.8l-4.5-4.5',
 winMin:'M5 12h14',winMax:'M6 6h12v12H6Z',winRestore:'M9 9h9v9H9ZM6 15V6h9',winClose:'M6.5 6.5l11 11M17.5 6.5l-11 11',
 mute:'M4 9.5v5h3.5L12 18.5v-13L7.5 9.5H4ZM15.5 9.5l5 5M20.5 9.5l-5 5'
}
function icon(el,k,size=18){if(el.dataset.icon===k+size)return;el.dataset.icon=k+size;el.innerHTML=k==='menu'
 ?'<svg width="'+size+'" height="'+size+'" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg>'
 :'<svg width="'+size+'" height="'+size+'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="'+(size>=19?1.7:1.6)+'" stroke-linecap="round" stroke-linejoin="round"><path d="'+icons[k]+'"/></svg>'}
for(const [id,k] of [['back','back'],['forward','forward'],['reload','reload'],['start','home'],['newTab','plus'],['historyBtn','history'],['favoritesBtn','star'],['menuBtn','menu'],['star','star']])icon($('#'+id),k,id==='newTab'?16:19)
$('#files').insertAdjacentHTML('afterbegin','<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="'+icons.download+'"/></svg>')
icon($('#lock'),'globe',14)
let loading=false,hasPage=false,address='',tabs=[],activeTabId=null
const cmd=d=>browser.command(d).catch(()=>{})
$('#back').onclick=()=>cmd({op:'back'})
$('#forward').onclick=()=>cmd({op:'forward'})
$('#reload').onclick=()=>cmd({op:loading?'stop':'reload'})
$('#start').onclick=()=>cmd({op:'home'})
$('#newTab').onclick=()=>cmd({op:'newTab'})
$('#retry').onclick=()=>cmd({op:'reload'})
$('#star').onclick=()=>cmd({op:'toggleFavorite'})
$('#zoom').onclick=()=>cmd({op:'zoom',delta:0})
$('#historyBtn').onclick=()=>cmd({op:'panel',kind:'history'})
$('#favoritesBtn').onclick=()=>cmd({op:'panel',kind:'favorites'})
$('#files').onclick=()=>cmd({op:'panel',kind:'downloads'})
$('#menuBtn').onclick=()=>cmd({op:'menu'})
let windowMode='front',aiPaused=false,aiOperating=false,aiOwned=false
$('#floatBtn').innerHTML='<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M16 8V6.5A2.5 2.5 0 0 0 13.5 4H6.5A2.5 2.5 0 0 0 4 6.5v7A2.5 2.5 0 0 0 6.5 16H8"/></svg><span>悬浮小窗</span>'
$('#floatBtn').onclick=()=>cmd({op:'setMode',mode:'float'})
// 自绘窗口按钮(已去掉原生 titleBarOverlay,AI 边框右上角完整);最大化图标随状态同步
icon($('#winMin'),'winMin',15);icon($('#winMax'),'winMax',14);icon($('#winClose'),'winClose',15)
$('#winMin').onclick=()=>cmd({op:'winMin'})
$('#winMax').onclick=()=>cmd({op:'winMax'})
$('#winClose').onclick=()=>cmd({op:'winClose'})
function setMaximized(on){
 icon($('#winMax'),on?'winRestore':'winMax',14)
 $('#winMax').title=on?'还原':'最大化';$('#winMax').setAttribute('aria-label',on?'还原':'最大化')
}
// 悬浮按钮:窗口顶部居中,鼠标接近顶部出现,移开/超时隐藏;会话开始先露一下便于发现
let floatPeekTimer=null
function peekFloat(ms=1600){
 if($('#floatBtn').hidden)return
 document.body.classList.add('float-peek')
 clearTimeout(floatPeekTimer)
 floatPeekTimer=setTimeout(()=>document.body.classList.remove('float-peek'),ms)
}
document.addEventListener('mousemove',e=>{if(e.clientY<=54)peekFloat()})
document.addEventListener('mouseleave',()=>{
 clearTimeout(floatPeekTimer)
 floatPeekTimer=setTimeout(()=>document.body.classList.remove('float-peek'),400)
})
function go(text){const t=String(text||'').trim();if(t)cmd({op:'go',text:t})}
$('#addressForm').onsubmit=e=>{e.preventDefault();go($('#address').value);$('#address').blur()}
$('#homeForm').onsubmit=e=>{e.preventDefault();go($('#homeInput').value)}
function showFind(show=true){
 $('#find').hidden=!show
 reportChrome()
 cmd({op:'findBar',open:show})
 if(show){$('#findText').focus();$('#findText').select()}
 else cmd({op:'findStop'})
}
function find(forward=true,next=true){
 const t=$('#findText').value
 if(t)cmd({op:'find',text:t,forward,next})
 else{cmd({op:'findStop'});$('#findCount').textContent=''}
}
$('#findText').addEventListener('input',()=>find(true,false))
$('#findText').addEventListener('keydown',e=>{
 if(e.key==='Enter')find(!e.shiftKey)
 if(e.key==='Escape'){e.stopPropagation();showFind(false)}
})
$('#findPrev').onclick=()=>find(false)
$('#findNext').onclick=()=>find(true)
$('#findClose').onclick=()=>showFind(false)
document.addEventListener('keydown',e=>{
 const k=e.key.toLowerCase()
 if((e.ctrlKey||e.metaKey)&&k==='f'){e.preventDefault();showFind(true)}
 else if((e.ctrlKey||e.metaKey)&&k==='l'){e.preventDefault();$('#address').focus();$('#address').select()}
 else if((e.ctrlKey||e.metaKey)&&k==='t'){e.preventDefault();cmd({op:'newTab'})}
 else if((e.ctrlKey||e.metaKey)&&k==='w'){e.preventDefault();cmd({op:'closeTab',tabId:activeTabId})}
 else if((e.ctrlKey||e.metaKey)&&k==='h'){e.preventDefault();cmd({op:'panel',kind:'history'})}
 else if((e.ctrlKey||e.metaKey)&&k==='j'){e.preventDefault();cmd({op:'panel',kind:'downloads'})}
 else if((e.ctrlKey||e.metaKey)&&k==='d'){e.preventDefault();cmd({op:'toggleFavorite'})}
 else if(e.key==='Escape'&&!$('#find').hidden)showFind(false)
})
for(const sel of ['#address','#homeInput']){const el=$(sel);el.addEventListener('mousedown',e=>{if(document.activeElement!==el){e.preventDefault();el.focus();el.select()}})}
$('#address').onblur=()=>{$('#address').value=address}
$('#address').oninput=()=>$('#address').setCustomValidity('')
let chromeH=0
function reportChrome(){
 const h=$('#chrome').offsetHeight
 if(h&&h!==chromeH){chromeH=h;cmd({op:'chrome',height:h})}
}
new ResizeObserver(reportChrome).observe($('#chrome'))
const tabEls=new Map()
let lastActiveTabId=null
function renderTabs(){
 const box=$('#tabs')
 const seen=new Set()
 let prev=null
 for(const t of tabs){
  seen.add(t.id)
  let rec=tabEls.get(t.id)
  if(!rec){
   const el=document.createElement('div')
   el.setAttribute('role','tab');el.dataset.tabId=t.id
   const fav=document.createElement('span');fav.className='fav'
   const who=document.createElement('span');who.className='who';who.setAttribute('aria-hidden','true')
   const title=document.createElement('span');title.className='title'
   const mute=document.createElement('span');mute.className='mute';mute.title='已静音 · 右键标签可开启声音';mute.hidden=true
   icon(mute,'mute',13)
   const close=document.createElement('button');close.className='close';close.title='关闭标签页 · Ctrl W';close.setAttribute('aria-label','关闭标签页')
   icon(close,'close',11)
   el.append(fav,who,title,mute,close)
   rec={el,fav,who,title,mute,close,favKey:'',member:'',avatarKey:'',titleText:'',tip:'',muted:null}
   tabEls.set(t.id,rec)
   close.onclick=e=>{e.stopPropagation();cmd({op:'closeTab',tabId:t.id})}
   el.onclick=()=>{if(t.id!==activeTabId)cmd({op:'activateTab',tabId:t.id})}
   el.ondblclick=e=>{e.preventDefault();cmd({op:'closeTab',tabId:t.id})}
   el.oncontextmenu=e=>{e.preventDefault();cmd({op:'tabMenu',tabId:t.id})}
   el.onmousedown=e=>{if(e.button===1){e.preventDefault();cmd({op:'closeTab',tabId:t.id})}}
  }
  const {el,fav,who,title,mute}=rec
  if(rec.muted!==!!t.muted){rec.muted=!!t.muted;mute.hidden=!t.muted}
  const cls='tab'+(t.id===activeTabId?' active':'')
  if(el.className!==cls)el.className=cls
  const tip=(t.title||'新建网页')+' · '+t.member+(t.muted?' · 已静音':'')+(t.url?'\n'+t.url:'')
  if(rec.tip!==tip){rec.tip=tip;el.title=tip}
  const favKey=t.loading?'spin':(t.favicon||'globe')
  if(rec.favKey!==favKey){
   rec.favKey=favKey
   if(t.loading){const sp=document.createElement('span');sp.className='spin';fav.replaceChildren(sp)}
   else if(t.favicon){const img=document.createElement('img');img.src=t.favicon;img.alt='';fav.replaceChildren(img)}
   else{fav.replaceChildren();delete fav.dataset.icon;icon(fav,'globe',16)}
  }
  // 身份标记:圆形头像(真实头像优先,未登录为网站图标),不再用蓝色文字胶囊;
  // 成员名在标签 tooltip 里。无头像时显示名字首字圆。
  const avatarKey=(t.avatar||'')+'|'+t.member
  if(rec.avatarKey!==avatarKey){
   rec.avatarKey=avatarKey;rec.member=t.member;who.title=t.member
   if(t.avatar){const img=document.createElement('img');img.src=t.avatar;img.alt='';who.replaceChildren(img)}
   else who.textContent=Array.from(t.member||'·')[0]||'·'
  }
  const tt=t.title||'新建网页'
  if(rec.titleText!==tt){rec.titleText=tt;title.textContent=tt}
  // 仅顺序变化时才移动节点,避免整排重排闪烁
  if(prev===null){if(box.firstElementChild!==el)box.prepend(el)}
  else if(prev.nextElementSibling!==el)prev.after(el)
  prev=el
 }
 for(const [id,rec] of tabEls)if(!seen.has(id)){rec.el.remove();tabEls.delete(id)}
 if(activeTabId!==lastActiveTabId){
  lastActiveTabId=activeTabId
  const active=box.querySelector('.tab.active')
  if(active)active.scrollIntoView({block:'nearest',inline:'nearest'})
 }
}
let favsKey=''
function renderFavs(list){
 const key=JSON.stringify((list||[]).slice(0,8))
 if(key===favsKey)return;favsKey=key
 const box=$('#homeFavs')
 box.replaceChildren()
 for(const f of (list||[]).slice(0,8)){
  const b=document.createElement('button')
  b.textContent=f.title||f.url
  b.title=f.url
  b.onclick=()=>cmd({op:'go',text:f.url})
  box.append(b)
 }
}
browser.status(s=>{
 if(s.theme==='light'||s.theme==='dark')document.documentElement.dataset.theme=s.theme;else if(s.theme==='system')delete document.documentElement.dataset.theme
 if(s.tabs){tabs=s.tabs;activeTabId=s.activeTabId;renderTabs()}
 if(s.url!==undefined){
  address=s.url
  if(document.activeElement!==$('#address'))$('#address').value=s.url||''
  const secure=/^https:\/\//i.test(s.url||'')
  icon($('#lock'),s.url?(secure?'lock':'globe'):'search',14)
  $('#lock').classList.toggle('secure',secure)
 }
 if(s.invalid){$('#address').setCustomValidity('请输入有效的网页地址');$('#address').reportValidity()}
 if(s.error!==undefined)$('#failure').hidden=!s.error
 if(s.zoom){$('#zoom').textContent=s.zoom+'%';$('#zoom').hidden=s.zoom===100}
 if(s.favorite!==undefined){
  $('#star').classList.toggle('faved',!!s.favorite)
  $('#star').title=s.favorite?'取消收藏':'收藏此页 · Ctrl D'
 }
 if(s.downloads){
  const active=s.downloads.items.some(x=>x.active)
  $('#files').classList.toggle('on',active)
  $('#filesDot').hidden=!active
 }
 if(s.member){
  if(s.avatar!==undefined&&window.__homeAvatar!==s.avatar){
   window.__homeAvatar=s.avatar
   const logo=$('#homeLogo')
   if(s.avatar){const img=document.createElement('img');img.src=s.avatar;img.alt=s.member;logo.replaceChildren(img)}
   else logo.textContent='✦'
  }
  $('#homeTitle').textContent='以「'+s.member+'」身份浏览'
  $('#homeHint').textContent='此标签使用「'+s.member+'」的登录状态,历史与收藏按身份隔离'
 }
 if(s.favorites)renderFavs(s.favorites)
 if(s.hasPage!==undefined){
  hasPage=s.hasPage
  $('#home').hidden=hasPage
  if(!hasPage&&!s.error&&!aiOwned&&!aiOperating){$('#homeInput').focus();$('#homeInput').select()}
 }
 if(s.loading!==undefined){
  loading=s.loading
  icon($('#reload'),loading?'stop':'reload')
  $('#reload').title=loading?'停止':'刷新 · F5'
  $('#progress').classList.toggle('on',loading)
 }
 if(s.canBack!==undefined)$('#back').disabled=!s.canBack
 if(s.canForward!==undefined)$('#forward').disabled=!s.canForward
 if(s.findResult)$('#findCount').textContent=s.findResult.matches?s.findResult.active+'/'+s.findResult.matches:'无结果'
 if(s.focusFind)showFind(true)
 if(s.focusAddress){$('#address').focus();$('#address').select()}
 if(s.closeFind&&!$('#find').hidden)showFind(false)
 if(s.maximized!==undefined)setMaximized(!!s.maximized)
 if(s.owner)aiOwned=s.owner==='ai'
 if(s.windowMode){
  windowMode=s.windowMode
  document.body.classList.toggle('float-mode',windowMode==='float')
  $('#floatBtn').hidden=!aiOperating||windowMode==='float'
  if($('#floatBtn').hidden)document.body.classList.remove('float-peek')
  reportChrome()
 }
 if(s.operating!==undefined||s.paused!==undefined){
  if(s.paused!==undefined)aiPaused=!!s.paused
  const on=!!s.operating||aiPaused
  const wasOn=aiOperating
  aiOperating=on
  document.body.classList.toggle('ai-session',on)
  document.body.classList.toggle('ai-locked',on&&!aiPaused)
  $('#floatBtn').hidden=!on||windowMode==='float'
  // 外壳只剩边框环一圈;胶囊在独立透明视图里悬浮叠网页底部
  $('#aiFx').hidden=!on
  if(on&&!wasOn)peekFloat(2600)
  if(!on)document.body.classList.remove('float-peek')
 }
})
reportChrome()
cmd({op:'ready'})
