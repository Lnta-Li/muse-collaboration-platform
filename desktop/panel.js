'use strict'
const $=q=>document.querySelector(q)
const act=d=>panel.action(d).catch(()=>{})
let state={kind:'history',items:[]}
const titles={history:'历史记录',favorites:'收藏',downloads:'下载'}
const fmtSize=n=>{
 if(!n)return '0 B'
 const u=['B','KB','MB','GB'];let i=0
 while(n>=1024&&i<3){n/=1024;i++}
 return (i?n.toFixed(1):n)+' '+u[i]
}
const fmtTime=t=>{
 if(!t)return ''
 const d=new Date(t),now=new Date()
 const hm=String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0')
 if(d.toDateString()===now.toDateString())return hm
 return (d.getMonth()+1)+'月'+d.getDate()+'日 '+hm
}
const hostOf=u=>{try{return new URL(u).hostname}catch{return u}}
function empty(text){
 const d=document.createElement('div');d.className='empty';d.textContent=text;return d
}
function linkRow(item){
 const row=document.createElement('div');row.className='row';row.setAttribute('role','button');row.tabIndex=0
 const fav=document.createElement('span');fav.className='fav'
 if(item.favicon){const img=document.createElement('img');img.src=item.favicon;img.alt='';fav.append(img)}
 else fav.textContent='◎'
 const main=document.createElement('span');main.className='main'
 const t=document.createElement('div');t.className='t';t.textContent=item.title||hostOf(item.url)
 const u=document.createElement('div');u.className='u';u.textContent=hostOf(item.url)
 main.append(t,u)
 const meta=document.createElement('span');meta.className='meta';meta.textContent=fmtTime(item.time)
 const x=document.createElement('button');x.className='x';x.textContent='✕';x.title='删除'
 x.onclick=e=>{e.stopPropagation();act({op:'remove',url:item.url})}
 row.append(fav,main,meta,x)
 row.onclick=()=>act({op:'open',url:item.url})
 row.onkeydown=e=>{if(e.key==='Enter')act({op:'open',url:item.url})}
 return row
}
function downloadRow(item){
 const row=document.createElement('div');row.className='row';row.style.cursor='default'
 const fav=document.createElement('span');fav.className='fav';fav.textContent='↓'
 const main=document.createElement('span');main.className='main'
 const t=document.createElement('div');t.className='t';t.textContent=item.name;t.title=item.name
 main.append(t)
 const st=document.createElement('div');st.className='state'
 const pct=item.total?Math.min(100,Math.round(item.received/item.total*100)):0
 if(item.active){
  st.textContent=(item.paused?'已暂停':'下载中')+' · '+fmtSize(item.received)+(item.total?' / '+fmtSize(item.total)+' ('+pct+'%)':'')
  const bar=document.createElement('div');bar.className='bar'
  const fill=document.createElement('i');fill.style.width=(item.total?pct:8)+'%'
  bar.append(fill);main.append(st,bar)
 }else if(item.state==='completed'){
  st.textContent='已完成 · '+fmtSize(item.received||item.total)+' · '+fmtTime(item.time)
  main.append(st)
 }else{
  st.classList.add('err')
  st.textContent=(item.state==='cancelled'?'已取消':'下载失败')+' · '+fmtTime(item.time)
  main.append(st)
 }
 const acts=document.createElement('span');acts.className='acts'
 const btn=(label,op,title)=>{const b=document.createElement('button');b.textContent=label;b.title=title||label;b.onclick=()=>act({op,id:item.id});acts.append(b)}
 if(item.active){
  btn(item.paused?'继续':'暂停','pause')
  btn('取消','cancel')
 }else if(item.state==='completed'){
  btn('打开','openFile')
  btn('文件夹','reveal','打开所在文件夹')
  btn('删除','removeDownload','删除记录')
 }else btn('删除','removeDownload','删除记录')
 row.append(fav,main,acts)
 return row
}
function render(){
 $('#title').textContent=titles[state.kind]||'面板'
 $('#who').textContent=state.member||''
 $('#dot').style.setProperty('--member',state.color||'#0568dd')
 document.querySelector('main').style.setProperty('--member',state.color||'#0568dd')
 $('#filter').hidden=state.kind==='downloads'
 $('#filter').placeholder=state.kind==='history'?'搜索历史记录':'搜索收藏'
 $('#clear').textContent=state.kind==='downloads'?'清除记录':state.kind==='history'?'清除历史':''
 $('#clear').hidden=state.kind==='favorites'
 const q=$('#filter').value.trim().toLowerCase()
 const items=(state.items||[]).filter(x=>!q||((x.title||'')+' '+(x.url||'')).toLowerCase().includes(q))
 const list=$('#list');list.replaceChildren()
 if(!items.length)list.append(empty(state.kind==='history'?'暂无历史记录':state.kind==='favorites'?'暂无收藏,点地址栏星标收藏当前页':'暂无下载'))
 else for(const item of items)list.append(state.kind==='downloads'?downloadRow(item):linkRow(item))
 const footer=$('#footer');footer.replaceChildren()
 const addBtn=(label,op)=>{
  const b=document.createElement('button');b.textContent=label;b.onclick=()=>act({op});footer.append(b)
 }
 if(state.kind==='downloads')addBtn('打开下载文件夹','openFolder')
 else if(state.kind==='favorites'&&state.currentUrl&&!state.currentFaved)addBtn('收藏当前页','favoriteCurrent')
 footer.hidden=!footer.children.length
}
$('#filter').addEventListener('input',render)
$('#clear').onclick=()=>act({op:'clear'})
document.addEventListener('keydown',e=>{
 if(e.key==='Escape')act({op:'close'})
})
panel.state(s=>{
 if(s.theme==='light'||s.theme==='dark')document.documentElement.dataset.theme=s.theme;else if(s.theme==='system')delete document.documentElement.dataset.theme
 const kindChanged=s.kind!==state.kind
 state=s
 if(kindChanged){$('#filter').value=''}
 render()
 if(kindChanged&&s.kind!=='downloads')$('#filter').focus()
 if(s.token)requestAnimationFrame(()=>requestAnimationFrame(()=>act({op:'painted',token:s.token})))
})
act({op:'ready'})
