'use strict'
const $=q=>document.querySelector(q)
const icons={back:'M15 5l-7 7 7 7',forward:'M9 5l7 7-7 7',reload:'M20 10a8 8 0 1 0-1 6 M20 4v6h-6',stop:'M7 7l10 10M17 7L7 17',search:'M11 5a6 6 0 1 0 0 12 6 6 0 0 0 0-12 M20 20l-3.8-3.8'}
function icon(el,k){el.innerHTML='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="'+icons[k]+'"/></svg>'}
icon($('#back'),'back');icon($('#forward'),'forward');icon($('#reload'),'reload');icon($('#searchForm button'),'search')
let loading=false,hasPage=false
const cmd=d=>browser.command(d).catch(()=>{})
$('#back').onclick=()=>cmd({op:'back'})
$('#forward').onclick=()=>cmd({op:'forward'})
$('#reload').onclick=()=>cmd({op:loading?'stop':'reload'})
function go(text){const t=String(text||'').trim();if(t)cmd({op:'go',text:t})}
$('#addressForm').onsubmit=e=>{e.preventDefault();go($('#address').value);$('#address').blur()}
$('#homeForm').onsubmit=e=>{e.preventDefault();go($('#homeInput').value)}
$('#searchForm').onsubmit=e=>{e.preventDefault();const t=$('#search').value.trim();if(t)cmd({op:'search',text:t})}
function showFind(show=true){
 $('#find').hidden=!show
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
 if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='f'){e.preventDefault();showFind(true)}
 else if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='l'){e.preventDefault();$('#address').focus();$('#address').select()}
 else if(e.key==='Escape'&&!$('#find').hidden)showFind(false)
})
for(const [key,op] of [['files','downloads'],['new','new'],['start','home'],['retry','reload']])$('#'+key).onclick=()=>cmd({op})
for(const [key,delta] of [['zoomIn',.1],['zoomOut',-.1],['zoom',0]])$('#'+key).onclick=()=>cmd({op:'zoom',delta})
let address=''
$('#address').onblur=()=>{$('#address').value=address}
$('#address').oninput=()=>$('#address').setCustomValidity('')
browser.status(s=>{
 if(s.url!==undefined)address=s.url
 if(s.invalid){$('#address').setCustomValidity('请输入有效的网页地址');$('#address').reportValidity()}
 if(s.error!==undefined)$('#failure').hidden=!s.error
 if(s.zoom)$('#zoom').textContent=s.zoom+'%'
 if(s.downloads)$('#files').classList.toggle('ongoing',s.downloads.items.some(x=>x.active))
 if(s.member)$('#homeTitle').textContent='以「'+s.member+'」身份浏览'
 if(s.url!==undefined&&document.activeElement!==$('#address'))$('#address').value=s.url||''
 if(s.hasPage!==undefined){hasPage=s.hasPage;$('#home').hidden=hasPage;if(!hasPage){$('#homeInput').focus();$('#homeInput').select()}}
 if(s.loading!==undefined){loading=s.loading;icon($('#reload'),loading?'stop':'reload');$('#reload').title=loading?'停止':'刷新 · F5';$('#progress').classList.toggle('on',loading)}
 if(s.canBack!==undefined)$('#back').disabled=!s.canBack
 if(s.canForward!==undefined)$('#forward').disabled=!s.canForward
 if(s.findResult)$('#findCount').textContent=s.findResult.matches?s.findResult.active+'/'+s.findResult.matches:'无结果'
 if(s.focusFind)showFind(true)
 if(s.focusAddress){$('#address').focus();$('#address').select()}
})
cmd({op:'ready'})
