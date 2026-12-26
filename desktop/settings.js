'use strict'
const dialog=$('dialog'),form=$('form'),fields=$('#fields')
const clearForm=()=>{
  for(const n of fields.querySelectorAll('input'))n.value=''
  delete fields.dataset.section
  fields.replaceChildren()
  form.onsubmit=null
}
dialog.onclose=()=>{if(!dialog.open)clearForm()}
$('#cancel').onclick=()=>dialog.close()
function popup(title,help,ok,save){
  clearForm()
  node(fields,'h2',title).id='caption'
  if(help)node(fields,'small',help)
  $('#ok').textContent=ok||'';$('#ok').hidden=!ok
  $('#cancel').textContent=ok?'取消':'关闭'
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
 const n=$('#formError')||node(fields,'p','','warning')
 n.id='formError';n.setAttribute('role','alert');n.textContent=msg
}
function input(label,value='',type='text',required=true){
 const el=node(node(fields,'label',label),'input')
 el.autocomplete='off';el.type=type;el.required=required
 el.value=value;el.spellcheck=false
 el.maxLength=type==='password'?1024:320
 return el
}
function action(label,callback,cls=''){
 const b=btn(fields,label,callback)
 b.type='button';b.className=cls
 return b
}
function accountInputs(c={}){
 const login=input('账号',c.login)
 const pass=input('密码',c.password,'password')
 return ()=>({login:login.value.trim(),password:pass.value})
}
function choose(title,items){
 const select=node(node(fields,'label',title),'select')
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
 node(fields,'small',v.capacity?'上轮校准样本共 '+Math.round(v.capacity)+' 秒。':'校准需从确认新周期开始持续观测到耗尽。样本不足时显示未知。')
}
function editAccount(id){
 const m=member(id)
 popup('账号设置',accountName(id)+' · 编号 '+m.code,'保存',async()=>{
   await call('rename',{id,alias:alias.value.trim()||(m.main?'主 Muse':'待登录账号')})
   dialog.close();await reloadModel()
 })
 const alias=input('备注名（留空用默认）',defaultAlias(m.alias)?'':m.alias,'text',false);alias.maxLength=48;alias.placeholder='默认：'+name(id)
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
   if(changed){dialog.close();notice('密码箱已更新')}else await settings()
 })
 const read=accountInputs({login})
 if(changed){
   $('#cancel').textContent='暂不保存'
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
 const row=node(fields,'div','','permRow')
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
function paintDownloads(state){
 const running=state.items.filter(x=>x.active).length
 $('#downloadBadge').dataset.used=state.items.length?'1':''
 $('#downloadBadge').hidden=mode||!state.items.length
 for(const id of ['downloads','downloadBadge']){
   $('#'+id).classList.toggle('ongoing',running>0)
   $('#'+id).title=(running?running+' 个文件下载中':'查看下载')+' · Ctrl J'
 }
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
async function downloadPanel(){
 const state=await call('downloads')
 popup('下载','仅记录本次运行的文件。清除记录会保留磁盘上的文件。')
 const dir=node(fields,'div','','directory')
 node(dir,'small','默认保存位置')
 node(dir,'b').id='folder'
 const choice=action('更改文件夹',async()=>{
   try{paintDownloads(await call('chooseFolder'))}catch{fail('此文件夹不可用，请另选可写目录。')}
 })
 const open=action('打开文件夹',async()=>{
   try{await call('openDownloads')}catch{fail('找不到文件夹，请重新选择。')}
 })
 dir.append(choice,open)
 switchRow('ask','每次下载前询问','选择新目录后将直接保存，重名时自动编号。',state.ask,async ask=>paintDownloads(await call('askDownload',{ask}))).id='askSave'
 node(fields,'div','','fileList').id='downloadList'
 node(fields,'small','暂无下载').id='noFiles'
 action('清除记录',async()=>paintDownloads(await call('clearDownloads'))).id='clearFiles'
 paintDownloads(state)
}
async function settings(){
 const s=await call('vault')
 popup('设置')
 action('下载与保存位置',downloadPanel,'preference')
 const sections=node(fields,'div','','settingsTabs')
 const buttons=[]
 for(const [key,text] of [['vault','安全密码箱'],['permissions','隐私与权限']]){
   const button=btn(sections,text,()=>{fields.dataset.section=key;for(const b of buttons)b.setAttribute('aria-pressed',String(b===button))})
   button.type='button';buttons.push(button)
 }
 buttons[0].setAttribute('aria-pressed','true');fields.dataset.section='vault'
 node(fields,'h3','安全密码箱','permTitle')
 node(fields,'small',s.available?'保存的密码由当前 Windows 用户加密保护，无需主密码。':'Windows 加密服务不可用，无法保存密码。')
 if(s.available){
   for(const m of model.members){
     const saved=s.saved.includes(m.id)
     if(m.hidden&&!saved)continue
     const row=node(fields,'div','','vaultRow')
     const b=node(row,'b',(m.hidden?'已移除 · ':'')+name(m.id));b.title=b.textContent
     const add=(t,fn)=>{const a=btn(row,t,fn);a.type='button'}
     if(!m.hidden){
       if(saved)add('登录',()=>savedLogin(m.id))
       add(saved?'更新':'保存',()=>entry(m.id))
     }
     if(saved)add('删除',()=>{
       popup('删除这条登录信息？',name(m.id)+' · 只删除密码箱记录，保留登录状态。','删除',async()=>{
         await call('forget',{id:m.id});await settings()
       })
     })
   }
 }
 const perms=await call('permissions').catch(()=>null)
 if(perms){
   node(fields,'h3','隐私与权限','permTitle permissionsStart')
   node(fields,'small','默认全部开启，关掉后立即生效（正在用麦克风/摄像头的页面需刷新）。定位还受 Windows 系统开关控制。')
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
   for(const [key,label,desc] of defs){
     switchRow(key,label,desc,!!perms[key],value=>call('permission',{key,value}))
   }
   action('打开 Windows 隐私设置',()=>call('privacySettings',{page:'privacy'}))
 }
 node(fields,'small','只保存你明确同意加入的账号密码，不读取浏览器存储。','settingsEnd')
 node(fields,'small','成员协作请使用官方页面中的 Muse Network。')
}
