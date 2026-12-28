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
async function editAccount(id){
 const m=member(id)
 popup('账号设置',accountName(id)+' · 编号 '+m.code,'保存',async()=>{
   await call('rename',{id,alias:alias.value.trim()||(m.main?'主 Muse':'待登录账号')})
   dialog.close();await reloadModel()
 })
 const alias=input('备注名（留空用默认）',defaultAlias(m.alias)?'':m.alias,'text',false);alias.maxLength=48;alias.placeholder='默认：'+name(id)
 action('密码 / 安全箱登录',()=>savedLogin(id))
 node(root(),'h3','已保存的网站密码','groupTitle')
 node(root(),'small','此身份在内建浏览器登录网站时保存,按身份隔离,本机加密存储。')
 const siteBox=node(root(),'div','','group')
 const paintSites=list=>{
   siteBox.replaceChildren()
   if(!list.length)node(siteBox,'small','尚未保存网站密码')
   for(const s of list){
     const row=node(siteBox,'div','','vaultRow')
     const b=node(row,'b',s.origin.replace(/^https?:\/\//,'')+' · '+s.login);b.title=s.origin+' · '+s.login
     const reveal=btn(row,'查看',()=>{
       popup('查看密码？',s.origin+' · '+s.login+'\n确认后将显示明文密码。','确认查看',async()=>{
         const c=await call('sitePasswordReveal',{id,origin:s.origin,login:s.login})
         popup('网站密码',c.origin+'\n账号:'+c.login+'\n密码:'+c.password)
       })
     });reveal.type='button'
     const del=btn(row,'删除',async()=>paintSites(await call('sitePasswordDelete',{id,origin:s.origin,login:s.login})));del.type='button'
   }
 }
 paintSites(await call('sitePasswords',{id}).catch(()=>[]))
 node(root(),'h3','文件白名单','groupTitle')
 node(root(),'small','自动化操作此账号浏览器时，只允许读取下列文件夹内的文件。')
 const listBox=node(root(),'div','','group')
 const paint=list=>{
   listBox.replaceChildren()
   if(!list.length)node(listBox,'small','尚未添加文件夹')
   for(const dir of list){
     const row=node(listBox,'div','','vaultRow')
     const b=node(row,'b',dir);b.title=dir
     const del=btn(row,'删除',async()=>paint(await call('whitelistRemove',{id,dir})));del.type='button'
   }
 }
 paint(await call('whitelist',{id}).catch(()=>[]))
 action('添加文件夹…',async()=>paint(await call('whitelistChoose',{id})))
 const manual=input('或手动输入文件夹路径','','text',false);manual.maxLength=1024;manual.placeholder='例如 D:\\发布资源'
 action('添加路径',async()=>{
   if(!manual.value.trim())return fail('请先填写文件夹路径')
   paint(await call('whitelistAdd',{id,dir:manual.value.trim()}));manual.value=''
 })
 if(!m.main)action('从工作台移除',()=>{
   popup('移除 '+name(id),'将关闭此标签并停止刷新。登录环境、备注、历史额度与密码箱记录保留，可从“已移除”恢复。','确认移除',async()=>{
     await call('archive',{id});opened.delete(id)
     if(selected===id)selected=mainId()
     dialog.close();await reloadModel()
   })
 },'danger')
}
function restore(){
 popup('已移除账号','恢复后仍使用原来的独立登录环境。')
 for(const m of model.members.filter(m=>m.hidden))action('恢复 · '+name(m.id),async()=>{
   await call('restore',{id:m.id});dialog.close();await reloadModel()
 })
}
async function startLogin(id,auth){
 dialog.close();clearForm()
 await show(id,auth)
}
function newEntry(alias){
 return call('add',{alias:alias.trim()||'待登录账号'}).then(async id=>{await reloadModel();return id})
}
async function addDirect(){
 if(list().length>=10)return notice('最多同时使用 10 个账号')
 const id=await newEntry('')
 await show(id)
}
function addAccount(){
 if(list().length>=10)return notice('最多同时使用 10 个账号')
 popup('添加账号','可直接输入，也可前往官方页面登录。只有在这里输入的凭据才会触发保存提醒。','登录',()=>{
   const c=read()
   if(!c.login||!c.password)return fail('请填写账号和密码')
   promptSave(null,alias.value,c)
 })
 const alias=input('本地备注（选填）','','text',false);alias.maxLength=48
 const read=accountInputs()
 action('直接打开官方登录页',async()=>{
   const id=await newEntry(alias.value)
   dialog.close();await show(id)
 })
}
function promptSave(id,alias,c){
 popup('将密码保存到安全密码箱？','muse.ai · 仅在这台电脑保存。选“仅本次登录”将不会写入密码箱。','保存并登录',async()=>{
   const current=read()
   const state=await call('vault')
   if(!state.available)return fail('Windows 加密服务不可用，无法保存。')
   if(id&&state.saved.includes(id)){
     popup('更新已保存的密码？',name(id)+' · 保存后将替换原有凭据。','更新并登录',()=>commit(current))
   }else await commit(current)
 })
 const read=accountInputs(c)
 const commit=async current=>{
   if(!id)id=await newEntry(alias)
   await call('store',{id,...current})
   await startLogin(id,{saved:true})
 }
 action('仅本次登录',async()=>{
   const current=read()
   if(!current.login||!current.password)return fail('请填写账号和密码')
   if(!id)id=await newEntry(alias)
   await startLogin(id,current)
 })
}
function directLogin(id){
 popup('登录 Muse',name(id)+' · 将在这个账号的官方登录页继续。','登录',()=>promptSave(id,'',read()))
 const read=accountInputs()
}
async function entry(id,changed=false){
 const state=await call('vault')
 const login=await call('loginHint',{id})
 const saved=state.saved.includes(id)
 popup(changed?(saved?'更新密码箱里的密码？':'将新密码保存到密码箱？'):(saved?'更新登录信息':'保存登录信息'),
   name(id)+(changed?' · 网页提示密码已更改。请确认账号，填入刚设置的新密码。':' · 只在本机保存。'),saved?'更新密码':'保存',async()=>{
   await call('store',{id,...read()})
   if(changed){dialog.close();notice('密码箱已更新')}else await refreshSection('vault')
 })
 const read=accountInputs({login})
 if(changed){
   fields.querySelector(login?'input[type=password]':'input').focus()
 }
}
async function savedLogin(id){
 const s=await call('vault')
 if(!s.saved.includes(id))return directLogin(id)
 popup('使用已保存的密码登录？',name(id)+' · 仅在匹配的官方登录表单中使用。若已登录将保留当前会话。验证码和二次验证请本人完成。','登录',()=>startLogin(id,{saved:true}))
 action('改用其他登录信息',()=>directLogin(id))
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
 node(box,'small','暂无下载','emptyNote').id='noFiles'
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
     st.connected?'已连接 · '+st.deviceId:
     '连接中…'+(st.lastError?'（'+st.lastError+'）':'')
   status.classList.toggle('on',!!st.connected)
 }
 paintStatus(s)
 const statusTimer=setInterval(async()=>{
   if(!dialog.open||!dialog.contains(status))return clearInterval(statusTimer)
   paintStatus(await call('relayState').catch(()=>s))
 },1200)
 const enabledRow=switchRow('relayEnabled','启用浏览器操控','关闭后立即断开中继连接，配置保留。',!s.configured||s.enabled,async()=>{})
 statusBox.append(enabledRow.parentElement)
 // 服务器配置
 const serverBox=group('中继服务器','在你的服务器部署仓库 relay/ 里的中继程序（Node 18+，零依赖，公网建议 HTTPS 反向代理，详见 relay/README.md），再填下面三项。设备令牌只保存在本机并加密存储。')
 const url=input('服务器地址',s.url||'','text',false)
 url.placeholder='https://relay.example.com 或 https://example.com/collab-relay'
 url.maxLength=512
 const device=input('设备名称/ID（多台电脑共用中继时区分）',s.deviceId||'default','text',false)
 device.maxLength=64
 const token=input('设备令牌','','password',false)
 token.placeholder=s.hasToken?'已保存，留空不修改':'部署中继时生成的设备令牌'
 serverBox.append(url.parentElement,device.parentElement,token.parentElement)
 const serverBtns=btnRow(serverBox)
 rowAction(serverBtns,'保存并连接',async()=>{
   const r=await call('relaySave',{url:url.value.trim(),deviceId:device.value.trim(),token:token.value,enabled:enabledRow.checked})
   if(!r.ok)return fail(r.message||'保存失败，请检查输入。')
   notice('中继配置已保存')
   await back()
 },'primaryBtn')
 rowAction(serverBtns,'测试连接',async()=>{
   const r=await call('relayTest',{url:url.value.trim(),deviceId:device.value.trim(),token:token.value})
   if(r.ok){notice('中继连接成功');paintStatus(await call('relayState'))}
   else fail('连接失败：'+(r.message||'请检查地址与令牌'))
 })
 if(s.configured)rowAction(serverBtns,'清除配置',()=>{
   popup('清除中继配置？','将删除本机保存的服务器地址、设备令牌与全部控制令牌，浏览器操控随即关闭。服务器上的令牌哈希不受影响。','清除',async()=>{
     await call('relayClear')
     notice('中继配置已清除')
     await back()
   },{label:'取消',fn:back})
 },'danger')
 // 控制令牌:管理员(全成员)+每成员一把(只操作自己身份)
 const tokenBox=group('控制令牌','每个成员 Muse 一把自己的令牌，只能操作自己身份的内建浏览器；管理员令牌可操作全部成员。令牌只保存在本机加密配置里，服务器只存哈希。复制后请通过安全连接器录入，不要写在聊天明文里。')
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
       ?'旧令牌立即失效，已配置这把令牌的 Muse 需重新录入新令牌。'+(scope==='admin'?'本机 controller.json 会同步更新，已有通道不断。':'只影响这个成员，不影响其他成员与管理员令牌。')
       :'生成后把这把令牌通过安全连接器录入对应 Muse，它只能操作这个成员身份。'
     popup((info.has?'重置':'生成')+label+'？',warn,info.has?'确认重置':'确认生成',async()=>{
       const r=await call('relayRotateToken',{scope})
       if(!r.ok)return fail('操作失败：'+(r.message||'请检查中继连接'))
       notice(label+(info.has?'已重置':'已生成')+'，旧令牌已失效')
       await back()
     },{label:'取消',fn:back})
   },info.has?'danger':'')
 }
 tokenRow('admin','管理员令牌','可操作全部成员身份',tokens.admin)
 for(const m of model.members){
   if(m.hidden)continue
   tokenRow(m.code,name(m.id)+' 的令牌','只能操作「'+name(m.id)+'」身份（编号 '+m.code+'）',tokens.members[m.code]||{has:false,masked:''})
 }
 if(!s.configured)node(tokenBox,'small','先保存上面的中继服务器配置，才能生成成员令牌。','emptyNote')
 // 配置口令:按成员生成,令牌单独复制
 const phraseBox=group('配置口令','选好成员后复制口令，粘贴到对应成员 Muse 的输入框发送；令牌在上面单独复制，通过安全连接器录入。每个 Muse 配置一次即可。')
 const members=model.members.filter(m=>!m.hidden)
 const memberSel=choose('发给哪个成员',members.map(m=>[m.code,name(m.id)+'（编号 '+m.code+'）']))
 phraseBox.append(memberSel.parentElement)
 const copyBtn=rowAction(btnRow(phraseBox),'复制配置口令',async()=>{
   const code=memberSel.value
   const label=name(members.find(m=>m.code===code).id)
   const phrase=[
     '你现在运行在「多AI协作平台」应用里。这个应用有内建浏览器，每个成员身份的登录态互相隔离。',
     '你可以通过中继 API 操作内建浏览器：以你自己的成员身份（'+label+'，编号 '+code+'）打开网页、点击、填文字、上传该账号白名单文件夹内的文件、读页面状态、截图。发布动作默认停在发布前等我确认，不要自动发布。',
     '中继地址：'+(url.value.trim()||'（尚未配置，请先在应用设置里填写）'),
     '设备名称/ID：'+(device.value.trim()||'default'),
     '你的控制令牌不要写在聊天明文里：请通过安全连接器录入（我会在应用设置「浏览器操控 → 控制令牌」里复制你自己的令牌，再在安全页面填写）。这把令牌只能操作你自己的身份，命令里 member 填 '+code+' 或不填。连接方式：POST 中继地址 + /command，请求头 x-relay-token 带控制令牌，JSON 体含 deviceId、member、action。常用 action：open / newTab / goto / tabs / click / fill / type / keyboard / coordinateClick / scroll / state / upload / screenshot / stopBeforePublish。click/fill 按 selector 或 text/aria-label 定位（穿透 shadow DOM），动作走真实鼠标键盘输入，默认拟人节奏，不要试图脚本注入赋值。发送/发布按钮默认拦截，停在发送前等我确认；我明确授权发送时才传 allowSend:true。',
     '不要用云浏览器，不要用 Chrome 扩展，就用这个中继操作应用的内建浏览器。配置一次即可，之后记住这个方式。'
   ].join('\n')
   try{await navigator.clipboard.writeText(phrase)}
   catch{
     const t=document.createElement('textarea');t.value=phrase;document.body.append(t);t.select()
     document.execCommand('copy');t.remove()
   }
   copyBtn.textContent='已复制 ✓'
   notice('配置口令已复制')
   setTimeout(()=>copyBtn.textContent='复制配置口令',2000)
 },'copyPhrase')
 node(root(),'small','安全规则不变：文件上传限账号白名单；发布动作默认拦截、停在发布前等本人确认；操作写入本机日志。','emptyNote')
}
async function vaultPanel(embedded){
 const s=await call('vault')
 const desc=s.available?'保存的密码由当前 Windows 用户加密保护，无需主密码。':'Windows 加密服务不可用，无法保存密码。'
 if(embedded)paneHead('安全密码箱',desc)
 else popup('安全密码箱',desc)
 if(s.available){
   const box=group()
   for(const m of model.members){
     const saved=s.saved.includes(m.id)
     if(m.hidden&&!saved)continue
     const row=node(box,'div','','vaultRow')
     const b=node(row,'b',(m.hidden?'已移除 · ':'')+name(m.id));b.title=b.textContent
     const add=(t,fn)=>{const a=btn(row,t,fn);a.type='button'}
     if(!m.hidden){
       if(saved)add('登录',()=>savedLogin(m.id))
       add(saved?'更新':'保存',()=>entry(m.id))
     }
     if(saved)add('删除',()=>{
       popup('删除这条登录信息？',name(m.id)+' · 只删除密码箱记录，保留登录状态。','删除',async()=>{
         await call('forget',{id:m.id});await refreshSection('vault')
       },{label:'取消',fn:()=>refreshSection('vault')})
     })
   }
 }
 node(root(),'small','只保存你明确同意加入的账号密码，不读取浏览器存储。','emptyNote')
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
// 设置大窗口:左侧设置项列表,右侧具体条目,点击切换不关窗口。
const SETTINGS_SECTIONS=[
 ['download','下载与保存位置','默认位置与下载记录',downloadPanel],
 ['relay','浏览器操控（中继）','中继服务器与控制令牌',relayPanel],
 ['vault','安全密码箱','本机加密保存的登录信息',vaultPanel],
 ['permissions','隐私与权限','麦克风、摄像头等开关',permissionsPanel]
]
async function openSettings(section='download'){
 settingsSection=section
 popup('设置')
 dialog.classList.add('settingsWide')
 const layout=node(fields,'div','','settingsLayout')
 const nav=node(layout,'nav','','settingsNav')
 nav.setAttribute('aria-label','设置项')
 const content=node(layout,'div','','settingsContent')
 const navBtns=new Map()
 for(const [key,label,desc] of SETTINGS_SECTIONS){
   const b=btn(nav,'',()=>showSection(key))
   b.type='button';b.className='settingsNavItem'
   node(b,'b',label)
   node(b,'small',desc)
   navBtns.set(key,b)
 }
 node(nav,'small','成员协作请使用官方页面中的 Muse Network。','settingsNavNote')
 let showSeq=0
 async function showSection(key){
   const seq=++showSeq
   settingsSection=key
   for(const [k,b] of navBtns){
     b.classList.toggle('selected',k===key)
     b.setAttribute('aria-current',k===key?'page':'false')
   }
   content.replaceChildren()
   content.scrollTop=0
   pane=content
   const panel=SETTINGS_SECTIONS.find(([k])=>k===key)[3]
   try{await panel(true)}
   catch{if(seq===showSeq)fail('设置页打开失败，请重试。')}
   if(seq!==showSeq)return showSection(settingsSection)
   pane=content
 }
 await showSection(section)
}
// 确认弹窗结束后回到原设置页(整窗重开设置,停在同一项)。
async function refreshSection(section){
 await openSettings(section||settingsSection)
}
async function settings(){
 await openSettings(settingsSection||'download')
}
