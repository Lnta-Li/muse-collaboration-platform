'use strict'
const dialog=$('dialog'),form=$('form'),fields=$('#fields')
// 设置大窗口:左侧列表+右侧内容。pane 非空时各设置页渲染进右栏,不关窗口切换;
// 确认弹窗仍走 popup() 整窗,取消/完成后回到原设置页。
let pane=null,settingsSection='download'
const root=()=>pane||fields
const clearForm=()=>{
  for(const n of fields.querySelectorAll('input'))n.value=''
  delete fields.dataset.section
  fields.replaceChildren()
  form.onsubmit=null
  pane=null
  dialog.classList.remove('settingsWide')
}
dialog.onclose=()=>{if(!dialog.open)clearForm()}
$('#dialogClose').onclick=()=>dialog.close()
dialog.addEventListener('click',e=>{
  if(e.target!==dialog)return
  const r=dialog.getBoundingClientRect()
  if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)dialog.close()
})
function popup(title,help,ok,save,cancel){
  clearForm()
  node(fields,'h2',title).id='caption'
  if(help)node(fields,'p',help,'popupHelp')
  $('#ok').textContent=ok||'';$('#ok').hidden=!ok
  const cancelBtn=$('#cancel')
  cancelBtn.hidden=!cancel
  cancelBtn.textContent=cancel?.label||'取消'
  cancelBtn.onclick=cancel?()=>run(cancel.fn):null
  dialog.querySelector('.actions').hidden=!ok&&!cancel
  form.onsubmit=e=>{
    e.preventDefault()
    if(!save)return
    run(async()=>{
      $('#ok').disabled=true
      try{await save()}
      catch{fail('操作未完成，请检查输入并重试。')}
      finally{$('#ok').disabled=false}
    })
  }
  if(!dialog.open)dialog.showModal()
}
function fail(msg){
 if(!dialog.open)return notice(msg)
 const n=$('#formError')||node(root(),'p','','warning')
 n.id='formError';n.setAttribute('role','alert');n.textContent=msg
}
function input(label,value='',type='text',required=true){
 const el=node(node(root(),'label',label,'fieldLabel'),'input')
 el.autocomplete='off';el.type=type;el.required=required
 el.value=value;el.spellcheck=false
 el.maxLength=type==='password'?1024:320
 return el
}
function action(label,callback,cls=''){
 const b=btn(root(),label,callback)
 b.type='button';b.className=cls
 return b
}
// 设置页分组:标题+说明+卡片,各页共用同一间距/字号层级。
function paneHead(title,desc){
  const head=node(root(),'div','','paneHead')
  node(head,'h2',title).id='caption'
  if(desc)node(head,'p',desc,'popupHelp')
  return head
}
function group(title,desc){
  if(title)node(root(),'h3',title,'groupTitle')
  if(desc)node(root(),'p',desc,'groupDesc')
  return node(root(),'div','','group')
}
function btnRow(parent=root()){
  return node(parent,'div','','btnRow')
}
function rowAction(parent,label,callback,cls=''){
  const b=btn(parent,label,callback);b.type='button';b.className=cls;return b
}
function accountInputs(c={}){
 const login=input('账号',c.login)
 const pass=input('密码',c.password,'password')
 return ()=>({login:login.value.trim(),password:pass.value})
}
function choose(title,items){
 const select=node(node(root(),'label',title,'fieldLabel'),'select')
 for(const [value,text] of items)node(select,'option',text).value=value
 return select
}
function editVideo(id){
 const v=q(id).video||{}
 popup('视频额度记录',name(id)+' · 只在明确知道新周期未使用时确认 100%。估计满 7 天不会自动恢复。','保存',async()=>{
   await call('video',{id,action:sel.value,at:sel.value==='manual'?new Date(date.value).getTime():Date.now()})
   dialog.close()
 })
 const sel=choose('操作',[['manual','记录或校正耗尽时间'],['fresh','确认新周期尚未使用（100%）'],['confirm','已恢复，但余量未知'],['clear','清除本地估算和校准记录']])
 const date=input('耗尽时间','','datetime-local')
 const local=t=>new Date(t-new Date(t).getTimezoneOffset()*60000).toISOString().slice(0,16)
 date.max=local(Date.now());date.value=local(v.start||Date.now())
 sel.onchange=()=>{date.parentElement.hidden=date.disabled=sel.value!=='manual'}
 node(root(),'small',v.capacity?'上轮校准样本共 '+Math.round(v.capacity)+' 秒。':'校准需从确认新周期开始持续观测到耗尽。样本不足时显示未知。')
}
let settingsMemberId=null
async function membersPanel(embedded){
 paneHead('成员账号','每个成员的登录与网站密码都在这里管理。名称是该账号的 Muse 名字，与头像一起在刷新时同步更新。')
 const members=list()
 if(!members.some(m=>m.id===settingsMemberId))settingsMemberId=members[0]?.id
 const picker=group('选择成员')
 const chips=node(picker,'div','','memberChips')
 for(const m of members){
   const chip=btn(chips,name(m.id),async()=>{settingsMemberId=m.id;await refreshSection('members')})
   chip.type='button';chip.classList.toggle('selected',m.id===settingsMemberId)
   chip.setAttribute('aria-pressed',String(m.id===settingsMemberId))
 }
 const id=settingsMemberId
 if(!id)return node(root(),'small','暂无成员账号','emptyNote')
 const m=member(id)
 const info=group('账号信息')
 const infoRow=(label,desc,control)=>{
   const row=node(info,'div','','permRow')
   const text=node(row,'div','','permText');node(text,'b',label);node(text,'small',desc)
   if(control)row.append(control)
   return row
 }
 infoRow('登录账号',name(id)+(q(id).email?' · '+q(id).email:'')+' · 编号 '+m.code+(m.main?' · 主账号':''))
 node(root(),'h3','已保存的密码','groupTitle')
 node(root(),'small','内建浏览器保存的网站密码都在这里，按成员隔离，本机加密存储，无需主密码。登录网站时选择保存密码后会出现在这里。')
 const siteBox=node(root(),'div','','group')
 const sitesWrap=node(siteBox,'div')
 const paintSites=list=>{
   sitesWrap.replaceChildren()
   if(!list.length)node(sitesWrap,'small','尚未保存网站密码','emptyRow')
   for(const s of list){
     const row=node(sitesWrap,'div','','vaultRow')
     const b=node(row,'b',s.origin.replace(/^https?:\/\//,'')+' · '+s.login);b.title=s.origin+' · '+s.login
     const reveal=btn(row,'查看',()=>{
       popup('查看密码？',s.origin+' · '+s.login+'\n确认后将显示明文密码。','确认查看',async()=>{
         const c=await call('sitePasswordReveal',{id,origin:s.origin,login:s.login})
         popup('网站密码',c.origin+'\n账号:'+c.login+'\n密码:'+c.password)
       },{label:'取消',fn:()=>refreshSection('members')})
     });reveal.type='button'
     const del=btn(row,'删除',async()=>paintSites(await call('sitePasswordDelete',{id,origin:s.origin,login:s.login})));del.type='button'
   }
 }
 paintSites(await call('sitePasswords',{id}).catch(()=>[]))
 if(!m.main){
   const dangerBox=group('移除账号','移除后该账号从协作中心消失，不提供恢复；需要时重新添加账号登录即可。')
   rowAction(btnRow(dangerBox),'从工作台移除',()=>{
     popup('移除 '+name(id),'将关闭此标签并停止刷新，账号从协作中心移除且不提供恢复。','确认移除',async()=>{
       await call('archive',{id});opened.delete(id)
       if(selected===id)selected=mainId()
       dialog.close();settingsMemberId=null;await reloadModel();await refreshSection('members')
     },{label:'取消',fn:()=>refreshSection('members')})
   },'danger')
 }
}
async function startLogin(id,auth){
 dialog.close();clearForm()
 await show(id,auth)
}
function newEntry(){
 return call('add').then(async id=>{await reloadModel();return id})
}
async function addDirect(){
 if(list().length>=10)return notice('最多同时使用 10 个账号')
 const id=await newEntry()
 await show(id)
}
function addAccount(){
 if(list().length>=10)return notice('最多同时使用 10 个账号')
 popup('添加账号','输入账号密码登录，或前往官方页面登录。登录时将像其他网站一样询问是否保存密码。','登录',async()=>{
   const c=read()
   if(!c.login||!c.password)return fail('请填写账号和密码')
   const id=await newEntry()
   await startLogin(id,c)
 })
 const read=accountInputs()
 action('直接打开官方登录页',async()=>{
   const id=await newEntry()
   dialog.close();await show(id)
 })
}
function switchRow(key,label,desc,checked,save){
 const row=node(root(),'div','','permRow')
 const text=node(row,'div','','permText')
 node(text,'b',label)
 node(text,'small',desc)
 const toggle=node(row,'input','','permToggle')
 toggle.type='checkbox';toggle.checked=checked;toggle.setAttribute('aria-label',label)
 toggle.onchange=async()=>{
   toggle.disabled=true
   try{await save(toggle.checked)}
   catch{toggle.checked=!toggle.checked;fail('设置失败，请检查目录或权限。')}
   finally{toggle.disabled=false}
 }
 return toggle
}
function bytes(n){
 if(n<1024)return n+' B'
 if(n<1048576)return (n/1024).toFixed(1)+' KB'
 return (n/1048576).toFixed(1)+' MB'
}
let downloadLastState=null,downloadSeenInit=false
const downloadPrev=new Map(),downloadUnseen=new Set()
const relevantDownloads=items=>items.filter(x=>!x.memberId||!selected||x.memberId===selected)
function paintDownloadBadge(){
 const badge=$('#downloadBadge'),state=downloadLastState
 const items=state?relevantDownloads(state.items):[]
 const running=items.filter(x=>x.active).length
 const unseen=items.some(x=>downloadUnseen.has(x.id))
 badge.dataset.used=items.length?'1':''
 badge.hidden=mode||!items.length
 badge.classList.toggle('ongoing',running>0)
 badge.classList.toggle('unseen',unseen&&!running)
 badge.title=(running?running+' 个文件下载中':unseen?'有新下载完成':'查看下载')+' · Ctrl J'
 const centerBtn=$('#downloads')
 const anyRunning=state?state.items.some(x=>x.active):false
 const anyUnseen=state?state.items.some(x=>downloadUnseen.has(x.id)):false
 centerBtn.classList.toggle('ongoing',anyRunning)
 centerBtn.classList.toggle('unseen',anyUnseen&&!anyRunning)
 centerBtn.title=(anyRunning?'文件下载中':anyUnseen?'有新下载完成':'查看下载')+' · Ctrl J'
}
function markDownloadsSeen(memberId){
 const items=downloadLastState?downloadLastState.items:[]
 for(const x of items)if(!memberId||!x.memberId||x.memberId===memberId)downloadUnseen.delete(x.id)
 paintDownloadBadge()
}
function paintDownloads(state){
 downloadLastState=state
 // 新完成/失败且未查看的下载才点亮按钮;首次载入的既有记录不算未读。
 const ids=new Set()
 for(const x of state.items){
   ids.add(x.id)
   const prev=downloadPrev.get(x.id)
   if(downloadSeenInit&&!x.active&&(prev===undefined||prev==='active'))downloadUnseen.add(x.id)
   downloadPrev.set(x.id,x.active?'active':x.state)
 }
 for(const id of [...downloadPrev.keys()])if(!ids.has(id)){downloadPrev.delete(id);downloadUnseen.delete(id)}
 downloadSeenInit=true
 paintDownloadBadge()
 const box=$('#downloadList')
 if(!box)return
 $('#folder').textContent=state.folder
 $('#askSave').checked=state.ask
 $('#clearFiles').disabled=!state.items.some(x=>!x.active)
 $('#noFiles').hidden=state.items.length>0
 const rows=new Map([...box.children].map(el=>[el.dataset.id,el]))
 for(const x of state.items){
   let row=rows.get(x.id)
   rows.delete(x.id)
   if(!row){
     row=node(box,'div','','fileItem');row.dataset.id=x.id
     const text=node(row,'div','','fileText')
     node(text,'b');node(text,'small')
     const bar=node(text,'progress');bar.max=1;bar.setAttribute('aria-label',x.name)
     node(row,'div','','fileActions')
   }
   const b=row.querySelector('b'),bar=row.querySelector('progress')
   b.textContent=b.title=x.name
   bar.hidden=!x.active
   if(x.total>0)bar.value=x.received/x.total
   else bar.removeAttribute('value')
   row.querySelector('small').textContent=x.active?(x.paused?'已暂停 · ':'')+bytes(x.received)+(x.total>0?' / '+bytes(x.total):''):
     ({completed:'已完成',interrupted:'下载中断',cancelled:'已取消'}[x.state]||'下载失败')
   const group=row.lastChild
   const signature=[x.active,x.paused,x.state].join()
   if(group.dataset.signature!==signature){
     group.dataset.signature=signature;group.replaceChildren()
     const add=(label,op)=>{
       const button=btn(group,label,async()=>{
         try{paintDownloads(await call(op,{id:x.id}))}catch{fail('文件已移动或操作不可用')}
       })
       button.type='button'
     }
     if(x.active){add(x.paused?'继续':'暂停','pauseDownload');add('取消','cancelDownload')}
     else if(x.state==='completed')add('显示位置','reveal')
   }
 }
 for(const row of rows.values())row.remove()
}
async function downloadPanel(embedded){
 const state=await call('downloads')
 if(embedded)paneHead('下载与保存位置','记录保存在本机。清除记录会保留磁盘上的文件。')
 else popup('下载','记录保存在本机。清除记录会保留磁盘上的文件。')
 const dir=node(root(),'div','','directory')
 node(dir,'small','默认保存位置')
 node(dir,'b').id='folder'
 const choice=action('更改文件夹',async()=>{
   try{paintDownloads(await call('chooseFolder'))}catch{fail('此文件夹不可用，请另选可写目录。')}
 })
 const open=action('打开文件夹',async()=>{
   try{await call('openDownloads')}catch{fail('找不到文件夹，请重新选择。')}
 })
 dir.append(choice,open)
 const box=group('下载记录')
 const ask=switchRow('ask','每次下载前询问','选择新目录后将直接保存，重名时自动编号。',state.ask,async ask=>paintDownloads(await call('askDownload',{ask})))
 ask.id='askSave'
 box.append(ask.parentElement)
 node(box,'div','','fileList').id='downloadList'
 node(box,'small','暂无下载','emptyRow').id='noFiles'
 const clear=rowAction(btnRow(box),'清除记录',async()=>paintDownloads(await call('clearDownloads')))
 clear.id='clearFiles'
 paintDownloads(state)
}

async function relayPanel(embedded){
 const s=await call('relayState').catch(()=>({configured:false}))
 if(embedded)paneHead('浏览器操控（中继服务器）','让控制端（例如你自己的 AI 助手）经你自己的中继服务器操作内建浏览器，与其他桥接服务无关。未配置时功能关闭，不影响正常使用。')
 else popup('浏览器操控（中继服务器）','让控制端（例如你自己的 AI 助手）经你自己的中继服务器操作内建浏览器，与其他桥接服务无关。未配置时功能关闭，不影响正常使用。')
 const back=()=>refreshSection('relay')
 // 状态与开关
 const statusBox=group('连接状态')
 const status=node(statusBox,'p','','relayStatus')
 const paintStatus=st=>{
   status.textContent=!st.configured?'未配置（功能关闭）':
     !st.enabled?'已配置，未启用':
     st.connected?'已连接':
     '连接中…'+(st.lastError?'（'+st.lastError+'）':'')
   status.classList.toggle('on',!!st.connected)
 }
 paintStatus(s)
 const statusTimer=setInterval(async()=>{
   if(!status.isConnected)return clearInterval(statusTimer)
   paintStatus(await call('relayState').catch(()=>s))
 },1200)
 const enabledRow=switchRow('relayEnabled','启用浏览器操控','拨动后点下方「保存并连接」生效；关闭后断开中继连接，配置保留。',!s.configured||s.enabled,async()=>{})
 statusBox.append(enabledRow.parentElement)
 // 悬浮小窗默认位置:四角可选,默认左下角;只影响新建悬浮窗,
 // 已手动拖动过的位置不被覆盖,改设置不移动正在悬浮的窗口。
 const floatBox=group('悬浮小窗')
 const floatState=await call('generalSettings').catch(()=>({floatCorner:'bottom-left'}))
 const floatRow=node(floatBox,'div','','permRow')
 const floatText=node(floatRow,'div','','permText')
 node(floatText,'b','悬浮小窗默认位置')
 node(floatText,'small','AI 操作时悬浮小窗首次出现的位置（当前显示器工作区内，避开任务栏）。手动拖动过后以拖动位置为准；改这里只影响之后新建的悬浮窗，不移动正在悬浮的窗口。')
 const floatSel=node(floatRow,'select','','rowSelect generalSelect')
 floatSel.setAttribute('aria-label','悬浮小窗默认位置')
 for(const [v,t] of [['top-left','左上角'],['top-right','右上角'],
   ['bottom-left','左下角'],['bottom-right','右下角']])
   node(floatSel,'option',t).value=v
 floatSel.value=floatState.floatCorner||'bottom-left'
 floatSel.onchange=async()=>{
   const prev=floatState.floatCorner||'bottom-left'
   floatSel.disabled=true
   try{await call('generalSetting',{key:'floatCorner',value:floatSel.value});
     floatState.floatCorner=floatSel.value;notice('悬浮小窗默认位置已保存')}
   catch{floatSel.value=prev;fail('设置失败，请重试。')}
   finally{floatSel.disabled=false}
 }
 // 文件白名单:全局一份,对所有成员生效(不再按成员分别设置)。
 node(root(),'h3','文件白名单','groupTitle')
 node(root(),'small','AI 自动化上传文件时，只允许读取下列文件夹内的文件，对所有成员生效。')
 const wlBox=node(root(),'div','','group')
 const paintWl=list=>{
   wlBox.replaceChildren()
   if(!list.length)node(wlBox,'small','尚未添加文件夹','emptyRow')
   for(const dir of list){
     const row=node(wlBox,'div','','vaultRow')
     const b=node(row,'b',dir);b.title=dir
     const del=btn(row,'删除',async()=>paintWl(await call('whitelistRemove',{dir})));del.type='button'
   }
 }
 paintWl(await call('whitelist').catch(()=>[]))
 rowAction(btnRow(),'添加文件夹…',async()=>paintWl(await call('whitelistChoose')))
 // 服务器配置
 const serverBox=group('中继服务器','在你的服务器部署仓库 relay/ 里的中继程序（Node 18+，零依赖，公网建议 HTTPS 反向代理，详见 relay/README.md），再填下面两项。服务器按服务器令牌识别设备，每台设备使用专属令牌；令牌只保存在本机并加密存储。')
 const url=input('服务器地址',s.url||'','text',false)
 url.placeholder='https://relay.example.com 或 https://example.com/collab-relay'
 url.maxLength=512
 const token=input('服务器令牌','','password',false)
 token.placeholder=s.hasToken?'已保存，留空不修改':'部署中继时生成的服务器令牌'
 serverBox.append(url.parentElement,token.parentElement)
 const serverBtns=btnRow(serverBox)
 rowAction(serverBtns,'保存并连接',async()=>{
   const r=await call('relaySave',{url:url.value.trim(),token:token.value,enabled:enabledRow.checked})
   if(!r.ok)return fail(r.message||'保存失败，请检查输入。')
   notice('中继配置已保存')
   await back()
 },'primaryBtn')
 rowAction(serverBtns,'测试连接',async()=>{
   const r=await call('relayTest',{url:url.value.trim(),token:token.value})
   if(r.ok){notice('中继连接成功');paintStatus(await call('relayState'))}
   else fail('连接失败：'+(r.message||'请检查地址与令牌'))
 })
 if(s.configured)rowAction(serverBtns,'清除配置',()=>{
   popup('清除中继配置？','将删除本机保存的服务器地址、服务器令牌与全部浏览器控制令牌，浏览器操控随即关闭。服务器上的令牌哈希不受影响。','清除',async()=>{
     await call('relayClear')
     notice('中继配置已清除')
     await back()
   },{label:'取消',fn:back})
 },'danger')
 // 浏览器控制令牌:全部成员令牌(scope=admin,协议标识)+成员令牌(仅操作自身身份)
 const tokenBox=group('浏览器控制令牌','Muse 向内建浏览器发送指令时使用的授权令牌，按成员隔离：每位成员仅可操作自身身份，全部成员令牌可操作全部成员身份。令牌仅保存在本机加密配置中，服务器仅保存哈希。复制后请通过安全连接器录入，不要在聊天中明文发送。')
 const tokens=s.controlTokens||{admin:{has:false,masked:''},members:{}}
 const tokenRow=(scope,label,desc,info)=>{
   const row=node(tokenBox,'div','','tokenRow')
   const text=node(row,'div','','tokenText')
   node(text,'b',label)
   node(text,'small',desc)
   node(text,'code',info.has?info.masked:'尚未生成','tokenMask')
   const btns=node(row,'div','','tokenBtns')
   const copy=rowAction(btns,'复制',()=>{
     popup('复制'+label+'？','令牌将复制到剪贴板。粘贴给 Muse 时请走安全连接器录入，不要发在聊天明文里。','复制令牌',async()=>{
       const r=await call('relayCopyToken',{scope})
       if(!r.ok)return fail(r.message||'复制失败')
       notice(label+'已复制')
       await back()
     },{label:'取消',fn:back})
   })
   copy.disabled=!info.has||!s.configured
   rowAction(btns,info.has?'重置':'生成',()=>{
     const warn=info.has
       ?'旧令牌立即失效，已配置该令牌的 Muse 需重新录入新令牌。'+(scope==='admin'?'本机 controller.json 会同步更新，已有通道不断。':'只影响这个成员，不影响其他成员与全部成员令牌。')
       :'生成后将该令牌通过安全连接器录入对应 Muse，该令牌仅可操作该成员身份。'
     popup((info.has?'重置':'生成')+label+'？',warn,info.has?'确认重置':'确认生成',async()=>{
       const r=await call('relayRotateToken',{scope})
       if(!r.ok)return fail('操作失败：'+(r.message||'请检查中继连接'))
       notice(label+(info.has?'已重置':'已生成')+'，旧令牌已失效')
       await back()
     },{label:'取消',fn:back})
   },info.has?'danger':'')
 }
 tokenRow('admin','全部成员浏览器控制令牌','可操作全部成员身份',tokens.admin)
 for(const m of model.members){
   if(m.hidden)continue
   tokenRow(m.code,name(m.id)+' 的浏览器控制令牌','只能操作「'+name(m.id)+'」身份（编号 '+m.code+'）',tokens.members[m.code]||{has:false,masked:''})
 }
 if(!s.configured)node(tokenBox,'small','先保存上面的中继服务器配置，才能生成浏览器控制令牌。','emptyRow')
 // 成员安装配置指令:按成员生成,浏览器控制令牌单独复制
 const phraseBox=group('成员安装配置指令','复制给对应成员 Muse 的配置文本，包含中继地址与浏览器控制令牌的录入说明。选择成员后复制，并粘贴到该成员 Muse 的输入框发送；浏览器控制令牌需在上方单独复制，并通过安全连接器录入。每位成员配置一次即可。')
 const members=model.members.filter(m=>!m.hidden)
 const memberSel=choose('选择成员',members.map(m=>[m.code,name(m.id)+'（编号 '+m.code+'）']))
 phraseBox.append(memberSel.parentElement)
 const copyBtn=rowAction(btnRow(phraseBox),'复制成员安装配置指令',async()=>{
   const code=memberSel.value
   const label=name(members.find(m=>m.code===code).id)
   const phrase=[
     '你现在运行在「多AI协作平台」应用里。这个应用有内建浏览器，每个成员身份的登录态互相隔离。',
     '你可以通过中继 API 操作内建浏览器：以你自己的成员身份（'+label+'，编号 '+code+'）打开网页、点击、填文字、上传文件白名单文件夹内的文件、读页面状态、截图。发布动作默认停在发布前等我确认，不要自动发布。',
     '中继地址：'+(url.value.trim()||'（尚未配置，请先在应用设置里填写）'),
     '你的浏览器控制令牌不要写在聊天明文里：请通过安全连接器录入（我会在应用设置「浏览器操控 → 浏览器控制令牌」里复制你自己的令牌，再在安全页面填写）。该令牌只能操作你自己的身份，命令里 member 填 '+code+' 或不填。连接方式：POST 中继地址 + /command，请求头 x-relay-token 带浏览器控制令牌，JSON 体含 member、action（不要填 deviceId，令牌自动落到这台电脑）。常用 action：open / newTab / goto / tabs / click / fill / type / keyboard / coordinateClick / scroll / state / upload / screenshot / stopBeforePublish。click/fill 按 selector 或 text/aria-label 定位（穿透 shadow DOM），动作走真实鼠标键盘输入，默认拟人节奏，不要试图脚本注入赋值。发送/发布按钮默认拦截，停在发送前等我确认；我明确授权发送时才传 allowSend:true。',
     '不要用云浏览器，不要用 Chrome 扩展，就用这个中继操作应用的内建浏览器。配置一次即可，之后记住这个方式。'
   ].join('\n')
   try{await navigator.clipboard.writeText(phrase)}
   catch{
     const t=document.createElement('textarea');t.value=phrase;document.body.append(t);t.select()
     document.execCommand('copy');t.remove()
   }
   copyBtn.textContent='已复制 ✓'
   notice('成员安装配置指令已复制')
   setTimeout(()=>copyBtn.textContent='复制成员安装配置指令',2000)
 },'copyPhrase')
 node(root(),'small','安全规则不变：文件上传限文件白名单（对所有成员生效）；发布动作默认拦截、停在发布前等本人确认；操作写入本机日志。','emptyNote')
 const soundBox=group('声音与悬浮小窗')
 const soundRows=[['标签静音','AI 新建的标签默认静音，你自己新建的标签默认有声；之后是否出声完全由你在标签上手动决定，AI 操作不会改动你的设置。'],['悬浮小窗','AI 操作时可把浏览器窗口缩成右下角小窗（固定 16:9）；悬浮中不能接管，恢复正常窗口后才能接管。']]
 for(const [label,desc] of soundRows){
   const r=node(soundBox,'div','','permRow')
   const t=node(r,'div','','permText');node(t,'b',label);node(t,'small',desc)
 }
}
async function permissionsPanel(embedded){
 const desc='默认全部开启，关掉后立即生效（正在用麦克风/摄像头的页面需刷新）。定位还受 Windows 系统开关控制。'
 if(embedded)paneHead('隐私与权限',desc)
 else popup('隐私与权限',desc)
 const perms=await call('permissions').catch(()=>null)
 if(!perms)return node(root(),'small','权限状态读取失败，请重试。','emptyNote')
 const defs=[
   ['microphone','麦克风','语音输入、语音对话'],
   ['camera','摄像头','视频通话、拍照上传'],
   ['geolocation','定位','网页获取当前位置'],
   ['notifications','通知','后台成员有新消息或任务完成时通知，点击切回对应账号'],
   ['clipboard','剪贴板','复制粘贴、粘贴图片'],
   ['screen','屏幕共享','分享屏幕画面'],
   ['midi','MIDI','MIDI 设备与 SysEx'],
   ['devices','USB / 串口 / HID / 蓝牙','网页连接外设'],
   ['display','全屏与指针锁定','全屏、鼠标锁定、窗口管理等']
 ]
 const box=group()
 for(const [key,label,desc] of defs){
   const toggle=switchRow(key,label,desc,!!perms[key],value=>call('permission',{key,value}))
   box.append(toggle.parentElement)
 }
 rowAction(btnRow(),'打开 Windows 隐私设置',()=>call('privacySettings',{page:'privacy'}))
}
// ===== 系统设置全屏页(Edge 式:左固定分类图标+标题,右分组卡片行) =====
const SETTINGS_ICONS={
 general:'M4 7h5m4 0h7M4 17h10m4 0h2 M13 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0 M18 17a2 2 0 1 1-4 0 2 2 0 0 1 4 0',
 members:'M16 19a4 4 0 0 0-8 0 M12 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7 M19 19a3 3 0 0 0-2-2.8 M17.5 4.6a3.5 3.5 0 0 1 0 6.3',
 download:'M12 3v12m-5-5 5 5 5-5M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3',
 relay:'M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z M3 8h18 M6.5 5.5h.1 M9.5 5.5h.1 M14.5 11.5l4.5 4.5-2.6.3-1.1 2.4z',
 vault:'M15 13a5 5 0 1 0-4-4L2 18v4h4v-3h3v-3h3z M16 7h.1',
 permissions:'M12 3l7 3v5c0 5-3.5 8-7 10-3.5-2-7-5-7-10V6z M9 12l2 2 4-4',
 about:'M12 8h.1M12 11v5 M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z',
 shortcuts:'M3 8a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z M7 10h.1M11 10h.1M15 10h.1M7 14h.1M17 14h.1M10 14h4'
}
async function generalPanel(){
 paneHead('通用','协作中心的外观、窗口与启动选项。')
 const state=await call('generalSettings').catch(()=>({theme:'system',closeAction:'quit',autoLaunch:false,silentStart:false}))
 const selectRow=(box,label,desc,options,value,save)=>{
   const row=node(box,'div','','permRow')
   const text=node(row,'div','','permText')
   node(text,'b',label);node(text,'small',desc)
   const sel=node(row,'select','','rowSelect generalSelect');sel.setAttribute('aria-label',label)
   for(const [v,t] of options)node(sel,'option',t).value=v
   sel.value=value
   sel.onchange=async()=>{
     const prev=value
     sel.disabled=true
     try{await save(sel.value);value=sel.value}
     catch{sel.value=prev;fail('设置失败，请重试。')}
     finally{sel.disabled=false}
   }
   return sel
 }
 const appearance=group('外观')
 selectRow(appearance,'外观主题','浅色、深色，或跟随 Windows 系统外观；立即生效并记住。',
   [['light','浅色'],['dark','深色'],['system','跟随系统']],state.theme,
   async theme=>{await call('generalSetting',{key:'theme',value:theme});applyThemeAttr(theme)})
 // 图标选择:黑色/白色 Muse/自定义图片。窗口与托盘立即换,桌面/开始
 // 菜单/任务栏固定快捷方式同步指向生成的 .ico 并通知系统刷新。
 const iconRow=node(appearance,'div','','permRow iconRow')
 const iconText=node(iconRow,'div','','permText')
 node(iconText,'b','图标选择')
 const iconDesc=node(iconText,'small',
  '程序图标立即生效：窗口、托盘、桌面、开始菜单与任务栏固定图标同步更换。自定义图片会自动居中裁切成圆角矩形。')
 const iconPick=node(iconRow,'div','','iconPick')
 let appIcon=state.appIcon||'black',customPreview=state.customIconPreview||null
 const fileInput=node(iconPick,'input');fileInput.type='file'
 fileInput.accept='image/png,image/jpeg,image/webp,image/bmp,image/gif'
 fileInput.hidden=true;fileInput.setAttribute('aria-label','上传自定义图标')
 const tiles={}
 const paintIcons=()=>{
   for(const [key,tile] of Object.entries(tiles)){
     const on=key===appIcon
     tile.classList.toggle('selected',on)
     tile.setAttribute('aria-pressed',String(on))
   }
   const img=tiles.custom.querySelector('img')
   if(customPreview){img.src=customPreview;img.hidden=false
     tiles.custom.querySelector('.iconUploadHint').hidden=true}
   else{img.hidden=true;tiles.custom.querySelector('.iconUploadHint').hidden=false}
   replaceBtn.hidden=!customPreview
 }
 const applyResult=r=>{
   if(r&&r.ok===false){fail(r.message||'图标应用失败，请重试。');return false}
   if(r&&r.appIcon)appIcon=r.appIcon
   if(r&&'customIconPreview'in r)customPreview=r.customIconPreview
   paintIcons()
   notice('图标已更换，桌面与任务栏图标同步更新')
   return true
 }
 const chooseIcon=async key=>{
   if(key===appIcon&&key!=='custom')return
   if(key==='custom'&&!customPreview){fileInput.click();return}
   const prev=appIcon;appIcon=key;paintIcons()
   try{applyResult(await call('generalSetting',{key:'appIcon',value:key}))}
   catch{appIcon=prev;paintIcons();fail('设置失败，请重试。')}
 }
 const makeTile=(key,label,src)=>{
   const tile=btn(iconPick,'',()=>chooseIcon(key));tile.type='button'
   tile.className='iconTile';tile.setAttribute('aria-label',label)
   const img=node(tile,'img');img.alt=label;if(src)img.src=src
   if(key==='custom')node(tile,'span','上传图片','iconUploadHint')
   node(tile,'span',label,'iconTileLabel')
   node(tile,'span','✓','iconTileCheck')
   tiles[key]=tile
   return tile
 }
 makeTile('black','黑色','assets/icon.png')
 makeTile('white','白色','assets/icon-white.png')
 makeTile('custom','自定义',customPreview||'')
 const replaceBtn=btn(iconPick,'更换图片',()=>fileInput.click())
 replaceBtn.type='button';replaceBtn.className='iconReplace'
 fileInput.onchange=()=>{
   const file=fileInput.files&&fileInput.files[0]
   fileInput.value=''
   if(!file)return
   if(file.size>8*1024*1024){fail('图片过大，请选择 8MB 以内的图片。');return}
   const reader=new FileReader()
   reader.onload=async()=>{
     try{applyResult(await call('appIconCustom',{dataUrl:String(reader.result||'')}))}
     catch{fail('图标上传失败，请重试。')}
   }
   reader.onerror=()=>fail('图片读取失败，请重试。')
   reader.readAsDataURL(file)
 }
 paintIcons()
 const winBox=group('窗口')
 selectRow(winBox,'关闭按钮动作','点击主窗口右上角关闭按钮时：最小化到系统托盘后程序继续运行，点托盘图标可重新打开或退出；直接退出则关闭程序。',
   [['tray','最小化到系统托盘'],['quit','直接退出程序']],state.closeAction,
   closeAction=>call('generalSetting',{key:'closeAction',value:closeAction}))
 const startBox=group('启动')
 // 静默启动随开机自启动显隐:自启动开着才显示,关掉即隐藏(开关值保留,
 // 重新打开自启动时按原值生效)。两行左对齐、同内边距,不做缩进层级。
 // 显隐随开关即时变化,保存失败则回滚显隐。
 let silentRow=null
 const auto=switchRow('autoLaunch','开机自启动','登录 Windows 后自动打开多AI协作平台。',!!state.autoLaunch,
   async value=>{
     if(silentRow)silentRow.hidden=!value
     try{await call('generalSetting',{key:'autoLaunch',value})}
     catch(e){if(silentRow)silentRow.hidden=value;throw e}
   })
 startBox.append(auto.parentElement)
 const silent=switchRow('silentStart','静默启动','开机自启动时不打开窗口，只在右下角系统托盘运行，点托盘图标可打开；手动打开程序时正常显示窗口。',!!state.silentStart,
   value=>call('generalSetting',{key:'silentStart',value}))
 silentRow=silent.parentElement
 silentRow.hidden=!state.autoLaunch
 startBox.append(silentRow)
}
async function aboutPanel(){
 paneHead('关于','多AI协作平台')
 const box=group()
 const ver=$('#appVersion').textContent||''
 // 版本行右侧:检查更新按钮;发现新版变「更新」;点开关于即消蓝点
 const vr=node(box,'div','','permRow')
 const vt=node(vr,'div','','permText');node(vt,'b','版本')
 const vdesc=node(vt,'small',ver||'未知')
 const updBtn=btn(vr,'检查更新',null);updBtn.type='button';updBtn.className='updateBtn'
 const updMsg=node(vt,'small','','updateMsg');updMsg.hidden=true
 // V1.7.27:下载进度条+取消按钮。更新是主进程后台任务,本页只负责显示
 // 推送来的 job 状态;不走 run() 全局 busy 锁,下载期间界面照常操作,
 // 切走再回来靠 updateState 恢复进度显示。
 const updProg=node(box,'div','','updateProgress');updProg.hidden=true
 const updBar=node(updProg,'div','','updateBar')
 const updFill=node(updBar,'div','','updateBarFill')
 const updProgText=node(updProg,'small','','updateProgressText')
 const cancelBtn=btn(updProg,'取消更新',null);cancelBtn.type='button'
 cancelBtn.className='updateBtn updateCancelBtn';cancelBtn.hidden=true
 const fmtBytes=n=>{const v=Number(n)||0
  if(v<1024)return v+' B'
  if(v<1048576)return (v/1024).toFixed(1)+' KB'
  if(v<1073741824)return (v/1048576).toFixed(1)+' MB'
  return (v/1073741824).toFixed(2)+' GB'}
 const paintUpdate=state=>{
   const d=state&&state.decision,job=state&&state.job
   window.__updateState=state
   if(typeof paintUpdateDots==='function')paintUpdateDots()
   const active=job&&['downloading','verifying','extracting','staging','restarting'].includes(job.phase)
   if(active){
     updBtn.disabled=true;updBtn.dataset.mode='busy'
     updBtn.textContent=job.phase==='downloading'&&job.percent!=null
       ?'下载中 '+job.percent+'%'
       :({downloading:'下载中…',verifying:'校验中…',extracting:'解压中…',
         staging:'准备更新…',restarting:'即将重启…'}[job.phase]||'更新中…')
     updProg.hidden=false
     updFill.style.width=(job.phase==='downloading'
       ?(job.percent==null?8:job.percent):100)+'%'
     updFill.classList.toggle('indeterminate',
       job.phase!=='downloading'||job.percent==null)
     updProgText.textContent=job.phase==='downloading'
       ?('正在下载 '+(job.latest||'')+'：'+fmtBytes(job.received)
         +(job.total?' / '+fmtBytes(job.total):'')
         +(job.percent!=null?'（'+job.percent+'%）':'')
         +(job.speed?' · '+fmtBytes(job.speed)+'/s':'')
         +'。可继续使用程序，切到其他页面也不影响。')
       :(job.message||'')
     cancelBtn.hidden=!job.cancellable
     updMsg.hidden=true
     return
   }
   updProg.hidden=true;cancelBtn.hidden=true;updBtn.disabled=false
   if(d&&d.status==='update-available'){
     updBtn.textContent='更新到 '+d.latest;updBtn.dataset.mode='install'
     updMsg.hidden=false
     updMsg.textContent=(job&&(job.phase==='error'||job.phase==='cancelled')&&job.message
       ?job.message+' '
       :d.message+'，点击「更新」将下载发行版并覆盖更新后重启，用户数据保留不动。')
   }else{
     updBtn.textContent='检查更新';updBtn.dataset.mode='check'
     if(d&&d.message){updMsg.hidden=false;updMsg.textContent=d.message}
   }
 }
 window.__paintUpdate=paintUpdate
 // 不走 run():检查/下载都不占用全局 busy,成员标签与设置分类照常切换
 updBtn.onclick=async()=>{
   if(updBtn.disabled)return
   updBtn.disabled=true
   try{
     if(updBtn.dataset.mode==='install'){
       updBtn.textContent='开始下载…'
       paintUpdate(await call('updateInstall'))
     }else{
       updBtn.textContent='检查中…'
       paintUpdate(await call('updateCheck'))
     }
   }catch{
     updMsg.hidden=false;updMsg.textContent='操作未完成，请稍后重试。'
     try{paintUpdate(await call('updateState'))}catch{}
   }finally{
     const job=window.__updateState&&window.__updateState.job
     if(!(job&&['downloading','verifying','extracting','staging','restarting'].includes(job.phase)))
       updBtn.disabled=false
   }
 }
 cancelBtn.onclick=async()=>{
   cancelBtn.disabled=true;cancelBtn.textContent='取消中…'
   try{paintUpdate(await call('updateCancel'))}catch{}
   finally{cancelBtn.disabled=false;cancelBtn.textContent='取消更新'}
 }
 try{paintUpdate(await call('updateState'))}catch{}
 // 点开关于页即视为已看过更新提示,蓝点移除(同一版本只提示一次)
 call('updateSeen').then(s=>{window.__updateState=s;
   if(typeof paintUpdateDots==='function')paintUpdateDots()}).catch(()=>{})
 const rows=[['数据位置','账号登录态、额度记录与已保存密码保存在本机 %LOCALAPPDATA%\\MuseCollaborationLab\\v1，不随程序文件夹迁移，覆盖更新不会动它。'],['成员协作','请使用官方页面中的 Muse Network。']]
 for(const [label,desc] of rows){
   const r=node(box,'div','','permRow')
   const t=node(r,'div','','permText');node(t,'b',label);node(t,'small',desc)
 }
}

function shortcutsPanel(){
 paneHead('快捷键','常用键盘快捷方式一览（暂不支持自定义）。')
 const mk=(title,items)=>{const box=group(title);for(const [k,v] of items){const r=node(box,'div','','permRow');const t=node(r,'div','','permText');node(t,'b',v);node(r,'span',k,'mutedText')}}
 mk('协作中心与工作区',[['Ctrl + Shift + A','在协作中心与工作区之间切换'],['Ctrl + J','打开下载面板'],['Ctrl + T','以当前成员新建浏览器窗口'],['Ctrl + W','关闭当前成员标签'],['Ctrl + Tab / Ctrl + Shift + Tab','切换成员标签'],['Ctrl + F','页内查找'],['协作中心内 Ctrl + F','搜索账号'],['Ctrl + + / − / 0','放大 / 缩小 / 恢复页面缩放'],['F5 / Ctrl + R','刷新']])
 mk('内建浏览器',[['Ctrl + T / Ctrl + W','新建 / 关闭标签'],['Ctrl + 1…9','切换到对应标签（9 为最后一个）'],['Ctrl + L','定位地址栏'],['Ctrl + D','收藏当前页'],['Ctrl + H','历史记录'],['Ctrl + Shift + O','收藏'],['Alt + ← / →','后退 / 前进'],['Ctrl + Shift + T','恢复最近关闭的标签']])
}

const SETTINGS_SECTIONS=[
 ['general','通用','外观、窗口与启动',generalPanel],
 ['members','成员账号','登录与网站密码',membersPanel],
 ['download','下载','保存位置与下载记录',downloadPanel],
 ['relay','浏览器操控','中继服务器、浏览器控制令牌、成员安装配置指令与文件白名单',relayPanel],
 ['permissions','隐私与权限','麦克风、摄像头等开关',permissionsPanel],
 ['shortcuts','快捷键','常用键盘快捷方式',shortcutsPanel],
 ['about','关于','版本与数据位置',aboutPanel]
]
let settingsShowSeq=0
async function openSettings(section='general'){
 settingsSection=section
 const page=$('#settingsPage'),centerSection=$('main section')
 centerSection.hidden=true;page.hidden=false
 page.replaceChildren()
 const layout=node(page,'div','','settingsLayout')
 const nav=node(layout,'nav','','settingsNav')
 nav.setAttribute('aria-label','设置分类')
 node(nav,'h1','系统设置','settingsTitle')
 const search=node(nav,'input','','settingsSearch')
 search.type='search';search.placeholder='搜索设置';search.setAttribute('aria-label','搜索设置');search.autocomplete='off'
 const content=node(layout,'div','','settingsContent')
 const navBtns=new Map()
 for(const [key,label,desc] of SETTINGS_SECTIONS){
   const b=btn(nav,'',()=>showSection(key))
   b.type='button';b.className='settingsNavItem';b.dataset.search=(label+' '+desc).toLowerCase()
   const ic=node(b,'span','','settingsNavIcon')
   ic.insertAdjacentHTML('afterbegin','<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="'+SETTINGS_ICONS[key]+'"/></svg>')
   node(b,'span',label,'settingsNavLabel')
   if(key==='about'){const dot=node(b,'span','','updateDot');dot.hidden=true;dot.setAttribute('aria-label','有新版本')}
   navBtns.set(key,b)
 }
 search.oninput=()=>{
   const q=search.value.trim().toLowerCase()
   for(const b of navBtns.values())b.hidden=!!q&&!b.dataset.search.includes(q)
 }
 const back=btn(nav,'返回协作中心',()=>closeSettings())
 back.type='button';back.className='settingsBack'
 async function showSection(key){
   const seq=++settingsShowSeq
   settingsSection=key
   for(const [k,b] of navBtns){
     b.classList.toggle('selected',k===key)
     b.setAttribute('aria-current',k===key?'page':'false')
   }
   content.replaceChildren();content.scrollTop=0
   pane=content
   const panel=SETTINGS_SECTIONS.find(([k])=>k===key)[3]
   try{await panel(true)}
   catch{if(seq===settingsShowSeq)fail('设置页打开失败，请重试。')}
   if(seq!==settingsShowSeq)return
   pane=content
 }
 page._showSection=showSection
 if(typeof paintUpdateDots==='function')paintUpdateDots()
 await showSection(section)
}
function closeSettings(){
 const page=$('#settingsPage')
 page.hidden=true;page.replaceChildren();pane=null
 $('main section').hidden=false
 render()
}
// 确认弹窗结束后回到原设置页同一分类。
async function refreshSection(section){
 const page=$('#settingsPage')
 if(page.hidden||!page._showSection)return openSettings(section||settingsSection)
 settingsSection=section||settingsSection
 await page._showSection(settingsSection)
}
async function settings(){
 await openSettings(settingsSection||'general')
}
