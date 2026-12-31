'use strict'
// 系统设置全屏页隔离验证:左分类导航/各分类/口令复制/返回协作中心/无备注名/无已移除与账号设置
const {_electron}=(()=>{try{return require('playwright')}catch{return require('playwright-core')}})()
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict')
const {spawn}=require('node:child_process')
const home=fs.mkdtempSync(path.join(__dirname,'tmp-settings-ui-'))
fs.writeFileSync(path.join(home,'.isolated-test'),'')
const shotDir=path.join(__dirname,'验收','2026-12-30-一次性配对码');fs.mkdirSync(shotDir,{recursive:true})
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
async function main(){
  const electron=await _electron.launch({executablePath:path.join(__dirname,'node_modules/electron/dist/electron.exe'),
    args:[path.join(__dirname,'workbench.cjs'),'--ui-test'],env:{...process.env,LAB_HOME:home,LAB_DIALOG_RESPONSE:'0'},timeout:30000})
  let p
  for(let i=0;i<80&&!p;i++){p=electron.windows().find(w=>w.url().endsWith('/workspace.html'));if(!p)await sleep(100)}
  assert(p,'workspace');p.setDefaultTimeout(10000)
  await sleep(800)
  // 进协作中心:无「已移除」按钮、无卡片「账号设置」,设置 tooltip 为系统设置
  await p.locator('#center').click();await sleep(400)
  assert.equal(await p.evaluate(()=>!!document.querySelector('#restore')),false,'no restore button')
  assert.equal(await p.evaluate(()=>document.querySelector('#settings').title),'系统设置')
  assert.equal(await p.evaluate(()=>[...document.querySelectorAll('article button')].some(b=>(b.getAttribute('aria-label')||'').includes('账号设置'))),false,'no per-card settings')
  // 无备注名编辑:卡片无铅笔/输入框,名称来自已登录账号资料(隔离环境未登录占位)
  const card=p.locator('article').first()
  assert.equal(await card.locator('.nameEdit').count(),0,'no pencil rename')
  assert.equal(await card.locator('.nameInput').count(),0,'no remark input')
  console.log('PASS no remark rename on card')
  // 打开系统设置全屏页
  await p.locator('#settings').click();await sleep(600)
  assert.equal(await p.evaluate(()=>!document.querySelector('#settingsPage').hidden),true,'settings page visible')
  assert.equal(await p.evaluate(()=>document.querySelector('dialog').open),false,'not a modal')
  const rows=await p.evaluate(()=>[...document.querySelectorAll('.settingsNavItem .settingsNavLabel')].map(b=>b.textContent.trim()))
  console.log('ROWS',JSON.stringify(rows))
  assert.deepEqual(rows,['通用','成员账号','下载','浏览器操控','隐私与权限','快捷键','关于'])
  await p.getByRole('button',{name:'通用'}).click();await sleep(800)
  await p.screenshot({path:path.join(shotDir,'01-通用.png')})
  const iconGeo=await p.evaluate(()=>{
    const tiles=[...document.querySelectorAll('#settingsPage .iconTile')]
    const custom=tiles.find(t=>t.getAttribute('aria-label')==='自定义')
    const hint=custom&&custom.querySelector('.iconUploadHint')
    const label=custom&&custom.querySelector('.iconTileLabel')
    const hr=hint&&hint.getBoundingClientRect(),cr=custom&&custom.getBoundingClientRect()
    return {tiles:tiles.map(t=>t.getAttribute('aria-label')),
      hintText:hint&&hint.textContent,labelText:label&&label.textContent,
      hintFont:hint&&getComputedStyle(hint).fontSize,
      centerDeltaX:hr&&cr?Math.abs((hr.left+hr.right)/2-(cr.left+cr.right)/2):null,
      pageText:document.querySelector('#settingsPage').textContent}})
  assert.deepEqual(iconGeo.tiles,['黑色','白色','自定义'],'icon tiles')
  assert.equal(iconGeo.hintText,'+','custom tile dashed box shows +')
  assert.equal(iconGeo.labelText,'自定义','custom label kept below')
  assert(!iconGeo.pageText.includes('上传图片'),'no upload text in custom tile')
  assert(iconGeo.centerDeltaX<1,'+ centered in tile: '+JSON.stringify(iconGeo))
  console.log('PASS custom icon tile + centered',JSON.stringify({...iconGeo,pageText:undefined}))
  await p.screenshot({path:path.join(shotDir,'07-外观-图标选择.png')})
  // 通用 V1.7.17:无成员卡片尺寸/快捷方式,有外观主题/关闭按钮动作/开机自启动
  const generalText=await p.evaluate(()=>document.querySelector('#settingsPage').textContent)
  assert(!generalText.includes('成员卡片尺寸')&&!generalText.includes('快捷方式'),'general old items removed')
  for(const t of ['外观主题','关闭按钮动作','开机自启动','静默启动','最小化到系统托盘','直接退出程序','跟随系统',
    '成员后台节流','开启时，后台成员页被节流以节省资源，可能延迟接收信息','关闭时，所有成员标签在后台持续保活并保持连接、实时接收信息，内存与耗电会增加'])
    assert(generalText.includes(t),'general has '+t)
  // 主题切换持久化:选深色 -> ui-state.json 落盘;再切回跟随系统
  await p.getByLabel('外观主题').selectOption('dark');await sleep(500)
  let uiState=JSON.parse(fs.readFileSync(path.join(home,'ui-state.json'),'utf8'))
  assert.equal(uiState.settings.theme,'dark','theme persisted')
  await p.getByLabel('外观主题').selectOption('system');await sleep(500)
  uiState=JSON.parse(fs.readFileSync(path.join(home,'ui-state.json'),'utf8'))
  assert.equal(uiState.settings.theme,'system','theme persisted back')
  // 静默启动是开机自启动的子选项:自启动关时隐藏(默认关)
  const silentVisible=()=>p.evaluate(()=>{const el=document.querySelector('[aria-label="静默启动"]')
    if(!el)return false;const r=el.closest('.permRow');return !!r&&!r.hidden&&getComputedStyle(r).display!=='none'})
  assert.equal(await silentVisible(),false,'silent row hidden when autoLaunch off')
  // 关闭按钮动作 + 开机自启动 + 静默启动持久化(测试模式不碰真实登录项)
  await p.getByLabel('关闭按钮动作').selectOption('tray');await sleep(500)
  await p.getByLabel('开机自启动').click();await sleep(500)
  assert.equal(await silentVisible(),true,'silent row visible when autoLaunch on')
  // 静默行与开机自启动行左对齐:行左缘、文字左缘、左内边距一致,不缩进
  const rowGeo=await p.evaluate(()=>{const row=l=>document.querySelector('[aria-label="'+l+'"]').closest('.permRow')
    const a=row('开机自启动'),s=row('静默启动')
    return {aLeft:a.getBoundingClientRect().left,sLeft:s.getBoundingClientRect().left,
      aText:a.querySelector('.permText').getBoundingClientRect().left,
      sText:s.querySelector('.permText').getBoundingClientRect().left,
      aPad:getComputedStyle(a).paddingLeft,sPad:getComputedStyle(s).paddingLeft}})
  assert(Math.abs(rowGeo.aLeft-rowGeo.sLeft)<0.5&&Math.abs(rowGeo.aText-rowGeo.sText)<0.5,
    'silent row left-aligned with autoLaunch row '+JSON.stringify(rowGeo))
  assert.equal(rowGeo.sPad,rowGeo.aPad,'silent row same left padding as autoLaunch row')
  await p.getByLabel('静默启动').click();await sleep(500)
  uiState=JSON.parse(fs.readFileSync(path.join(home,'ui-state.json'),'utf8'))
  assert.equal(uiState.settings.closeAction,'tray','close action persisted')
  assert.equal(uiState.settings.autoLaunch,true,'autoLaunch persisted')
  assert.equal(uiState.settings.silentStart,true,'silentStart persisted')
  await p.getByLabel('关闭按钮动作').selectOption('quit');await sleep(300)
  await p.getByLabel('开机自启动').click();await sleep(300)
  assert.equal(await silentVisible(),false,'silent row hidden again when autoLaunch off')
  uiState=JSON.parse(fs.readFileSync(path.join(home,'ui-state.json'),'utf8'))
  assert.equal(uiState.settings.autoLaunch,false,'autoLaunch off persisted')
  assert.equal(uiState.settings.silentStart,true,'silentStart value retained while hidden')
  console.log('PASS general settings persistence (theme/closeAction/autoLaunch/silentStart conditional)')
  // 成员后台节流:默认开启,行左对齐,切换持久化(关=保活,开=恢复节流)
  assert.equal(await p.getByLabel('成员后台节流').isChecked(),true,'member throttle defaults on')
  const throttleGeo=await p.evaluate(()=>{const row=l=>document.querySelector('[aria-label="'+l+'"]').closest('.permRow')
    const a=row('开机自启动'),t=row('成员后台节流')
    return {aLeft:a.getBoundingClientRect().left,tLeft:t.getBoundingClientRect().left,
      aText:a.querySelector('.permText').getBoundingClientRect().left,
      tText:t.querySelector('.permText').getBoundingClientRect().left,
      aPad:getComputedStyle(a).paddingLeft,tPad:getComputedStyle(t).paddingLeft}})
  assert(Math.abs(throttleGeo.aLeft-throttleGeo.tLeft)<0.5&&Math.abs(throttleGeo.aText-throttleGeo.tText)<0.5,
    'member throttle row left-aligned '+JSON.stringify(throttleGeo))
  assert.equal(throttleGeo.tPad,throttleGeo.aPad,'member throttle row same left padding')
  await p.getByLabel('成员后台节流').click();await sleep(500)
  uiState=JSON.parse(fs.readFileSync(path.join(home,'ui-state.json'),'utf8'))
  assert.equal(uiState.settings.memberThrottle,false,'member throttle off persisted')
  await p.getByLabel('成员后台节流').click();await sleep(500)
  uiState=JSON.parse(fs.readFileSync(path.join(home,'ui-state.json'),'utf8'))
  assert.equal(uiState.settings.memberThrottle,true,'member throttle on persisted')
  console.log('PASS member background throttle switch: default on, annotation, left-aligned, persisted')
  // 成员账号:无文件白名单、无手动路径,空状态行存在
  await p.getByRole('button',{name:'成员账号'}).click();await sleep(800)
  const membersText=await p.evaluate(()=>document.querySelector('#settingsPage').textContent)
  assert(!membersText.includes('文件白名单'),'whitelist not in members')
  assert(!membersText.includes('手动输入')&&!membersText.includes('添加路径'),'manual path input absent')
  assert(membersText.includes('尚未保存网站密码'),'empty site passwords note')
  assert(!membersText.includes('备注名'),'no remark name in settings')
  // 单行文字框统一排版:与单行输入框同高(38),整框(卡片)同高,文字垂直居中、左对齐
  const emptyGeo=await p.evaluate(()=>{const el=[...document.querySelectorAll('.emptyRow')].find(e=>e.textContent.includes('尚未保存'))
    if(!el)return null
    const range=document.createRange();range.selectNodeContents(el)
    const card=el.closest('.group').getBoundingClientRect(),row=el.getBoundingClientRect(),text=range.getBoundingClientRect()
    return {rowH:row.height,cardH:card.height,centerDelta:Math.abs((text.top+text.bottom)/2-(card.top+card.bottom)/2),
      leftDelta:text.left-card.left}})
  assert(emptyGeo&&Math.abs(emptyGeo.rowH-38)<0.5&&Math.abs(emptyGeo.cardH-38)<0.5,
    'empty box same height as single-line input: '+JSON.stringify(emptyGeo))
  assert(emptyGeo.centerDelta<1.5,'empty box text vertically centered: '+JSON.stringify(emptyGeo))
  await p.screenshot({path:path.join(shotDir,'02-成员账号.png')})
  // 密码箱已并入成员账号已保存的密码,无独立分类
  assert(membersText.includes('已保存的密码'),'saved passwords in members')
  assert(!membersText.includes('Muse 登录')&&!membersText.includes('已保存密码登录')&&!membersText.includes('· 未保存'),'no muse login row or unsaved entry')
  const inputFont=await p.evaluate(()=>{const el=document.querySelector('#settingsPage input:not([type=checkbox])');const cs=getComputedStyle(el);return{weight:cs.fontWeight,size:cs.fontSize}})
  assert.equal(inputFont.weight,'400','settings input regular weight: '+JSON.stringify(inputFont))
  console.log('PASS unified passwords + input font',JSON.stringify(inputFont))
  // 隐私
  await p.getByRole('button',{name:'隐私与权限'}).click();await sleep(600)
  assert(await p.evaluate(()=>document.querySelector('#settingsPage').textContent.includes('麦克风')))
  await p.screenshot({path:path.join(shotDir,'04-隐私权限.png')})
  // 浏览器操控:五板块顺序固定,浏览器控制只有一条安装口令
  await p.getByRole('button',{name:'浏览器操控'}).click();await sleep(800)
  const relayText=await p.evaluate(()=>document.querySelector('#settingsPage').textContent)
  assert(relayText.includes('AI可访问文件白名单')&&relayText.includes('对所有成员生效'),'global whitelist in browser control')
  assert(relayText.includes('尚未添加文件夹'),'whitelist empty note')
  console.log('PASS global whitelist UI in browser control')
  const groupTitles=await p.evaluate(()=>[...document.querySelectorAll('#settingsPage .groupTitle')].map(e=>e.textContent.trim()))
  assert.deepEqual(groupTitles,['连接状态','中继服务器配置','浏览器控制','AI可访问文件白名单','悬浮小窗'],
    'relay settings order: '+JSON.stringify(groupTitles))
  assert.equal(await p.locator('#settingsPage .installRow').count(),1,'single install row')
  assert.equal(await p.getByRole('button',{name:'复制安装包'}).count(),1,'single copy install package button')
  assert.equal(await p.getByRole('button',{name:'打开文件夹'}).count(),1,'open folder fallback button')
  assert.equal(await p.getByRole('button',{name:'复制文本口令'}).count(),1,'copy text command fallback button')
  assert(relayText.includes('浏览器控制技能安装'),'install row label')
  assert(relayText.includes('一次性配对码')&&relayText.includes('只能使用一次'),
    'install row explains one-time pairing code without long-term credential')
  for(const t of ['浏览器控制令牌','成员安装配置指令','声音与悬浮小窗','标签静音','服务器令牌管理','创建新令牌','设备名称/ID','设备标识','主人','朋友'])
    assert(!relayText.includes(t),'relay panel must not contain: '+t)
  assert(relayText.includes('服务器地址')&&relayText.includes('服务器令牌'),'address + server token fields')
  const fieldLabels=await p.evaluate(()=>[...document.querySelectorAll('#settingsPage label')].map(e=>e.textContent.trim()))
  assert(!fieldLabels.some(t=>t.startsWith('选择成员')),'no member selector field: '+JSON.stringify(fieldLabels))
  console.log('PASS browser-control simplification: order + single install row, no member/token UI')
  // 白名单空框与服务器地址输入框同高、文字居中
  const boxGeo=await p.evaluate(()=>{const input=[...document.querySelectorAll('#settingsPage input')].find(e=>e.placeholder.includes('relay.example'))
    const geo=t=>{const el=[...document.querySelectorAll('.emptyRow')].find(e=>e.textContent.includes(t));if(!el)return null
      const range=document.createRange();range.selectNodeContents(el)
      const card=el.closest('.group').getBoundingClientRect(),text=range.getBoundingClientRect()
      return {cardH:card.height,centerDelta:Math.abs((text.top+text.bottom)/2-(card.top+card.bottom)/2)}}
    return {inputH:input?input.getBoundingClientRect().height:0,
      whitelist:geo('尚未添加文件夹')}})
  for(const k of ['whitelist']){
    assert(boxGeo[k]&&Math.abs(boxGeo[k].cardH-boxGeo.inputH)<0.5,
      k+' box same height as input: '+JSON.stringify(boxGeo))
    assert(boxGeo[k].centerDelta<1.5,k+' box text vertically centered: '+JSON.stringify(boxGeo))}
  console.log('PASS single-line boxes unified height',JSON.stringify(boxGeo))
  // 未配置时点复制:底部 toast 提示先保存中继服务器配置,不复制空口令
  await p.getByRole('button',{name:'复制安装包'}).click();await sleep(600)
  let toast=await p.evaluate(()=>{const el=document.querySelector('#notice');const r=el.getBoundingClientRect()
    return {text:el.textContent,top:r.top,bottom:r.bottom,innerH:innerHeight,pos:getComputedStyle(el).position}})
  assert(toast.text.includes('请先保存中继服务器配置'),'unconfigured copy toast: '+JSON.stringify(toast))
  assert(toast.pos==='fixed'&&toast.bottom>toast.innerH-90&&toast.top>toast.innerH/2,
    'toast pinned to bottom: '+JSON.stringify(toast))
  console.log('PASS unconfigured copy bottom toast',JSON.stringify(toast))
  // 起假中继(隔离端口+隔离令牌文件),保存配置后凭据自动准备,复制口令成功
  const relayChild=spawn(process.execPath,[path.join(__dirname,'..','relay','server.cjs')],{
    env:{...process.env,RELAY_HOST:'127.0.0.1',RELAY_PORT:'0',
      RELAY_DEVICE_TOKEN:'dev-test-token',RELAY_CONTROLLER_TOKEN:'ctl-test-token',
      RELAY_TOKENS_FILE:path.join(home,'relay-tokens.json')},
    stdio:['ignore','pipe','pipe']})
  let relayBuf=''
  const relayPort=await new Promise((resolve,reject)=>{
    relayChild.stdout.on('data',d=>{relayBuf+=d;const m=relayBuf.match(/127\.0\.0\.1:(\d+)/);if(m)resolve(Number(m[1]))})
    relayChild.on('exit',()=>reject(Error('fake relay exited: '+relayBuf)))
    setTimeout(()=>reject(Error('fake relay start timeout')),8000)})
  const relayUrl='http://127.0.0.1:'+relayPort
  await p.locator('label',{hasText:'服务器地址'}).locator('input').fill(relayUrl)
  await p.locator('label',{hasText:'服务器令牌'}).locator('input').fill('dev-test-token')
  await p.getByRole('button',{name:'保存并连接'}).click();await sleep(1500)
  const relayState=await p.evaluate(async()=>desk.command({op:'relayState'}))
  console.log('RELAY_STATE',JSON.stringify(relayState))
  assert(relayState.configured&&relayState.connected&&relayState.installReady,
    'configured+connected+credential auto-provisioned: '+JSON.stringify(relayState))
  assert(!('controlTokens' in relayState),'no token data reaches renderer')
  // 全板块截图:拉高视口尽量一屏看全五板块顺序
  await p.setViewportSize({width:1440,height:1900});await sleep(600)
  await p.evaluate(()=>{document.querySelector('.settingsContent').scrollTop=0});await sleep(300)
  await p.screenshot({path:path.join(shotDir,'05-浏览器操控-五板块.png')})
  const titleRects=await p.evaluate(()=>[...document.querySelectorAll('#settingsPage .groupTitle')]
    .map(e=>{const r=e.getBoundingClientRect();return {t:e.textContent.trim(),top:Math.round(r.top),bottom:Math.round(r.bottom)}}))
  console.log('GROUP_RECTS',JSON.stringify(titleRects))
  // 复制安装包:生成带新鲜配对码的 zip 并复制文件到剪贴板,底部 toast 提示
  const copyBtn=p.getByRole('button',{name:'复制安装包'})
  await copyBtn.scrollIntoViewIfNeeded();await sleep(300)
  await copyBtn.click();await sleep(1200)
  toast=await p.evaluate(()=>{const el=document.querySelector('#notice');const r=el.getBoundingClientRect()
    return {text:el.textContent,top:r.top,bottom:r.bottom,innerH:innerHeight,pos:getComputedStyle(el).position}})
  console.log('COPY_TOAST',JSON.stringify(toast))
  assert(toast.text.includes('安装包已复制')&&toast.text.includes('Muse 对话框粘贴'),
    'copy success toast: '+JSON.stringify(toast))
  assert(toast.pos==='fixed'&&toast.bottom>toast.innerH-90&&toast.top>toast.innerH/2,
    'copy toast pinned to bottom: '+JSON.stringify(toast))
  await p.screenshot({path:path.join(shotDir,'06-复制安装包-底部提示.png')})
  // 安装包 zip 本体:五件套齐全,pairing.json 带中继地址+新鲜配对码,不含令牌
  const zipPath=path.join(home,'install-packages','browser-control-install.zip')
  assert(fs.existsSync(zipPath),'install package zip created: '+zipPath)
  const zipText=fs.readFileSync(zipPath).toString('utf8')
  for(const name of ['browser-control/README.md','browser-control/SKILL.md','browser-control/skill.yaml','browser-control/bin/browser_control.py','browser-control/pairing.json'])
    assert(zipText.includes(name),'install package contains '+name)
  assert(zipText.includes(relayUrl),'pairing.json carries relay url')
  assert(!zipText.includes('dev-test-token')&&!zipText.includes('ctl-test-token'),'install package carries no token')
  const zipPairCode=(zipText.match(/"pairing_code":\s*"(pair_[A-Za-z0-9_-]{40,})"/)||[])[1]
  assert.ok(zipPairCode,'pairing.json carries pairing code')
  console.log('PASS install package zip complete (template + pairing.json, no token)')
  // 打开文件夹兜底:返回已生成的 zip 路径(隔离环境不验 Explorer 窗口)
  const openFolder=await p.evaluate(async()=>desk.command({op:'relayOpenInstallFolder'}))
  assert(openFolder.ok&&openFolder.path===zipPath,'open folder fallback returns zip path: '+JSON.stringify(openFolder))
  console.log('PASS open folder fallback returns install package path')
  // 复制文本口令兜底:剪贴板文本口令带另一枚新鲜配对码
  await p.getByRole('button',{name:'复制文本口令'}).click();await sleep(700)
  // 验收:剪贴板口令只含中继地址+一次性配对码+安装说明,绝不含长期
  // 凭据/服务器令牌;兑换一次拿到安装凭据,第二次兑换必失败,兑换凭据
  // 能实际控制内建浏览器(help/open/state/click 往返)
  const clip=await electron.evaluate(({clipboard})=>clipboard.readText())
  const pairCode=(clip.match(/临时配对码:(pair_[A-Za-z0-9_-]{40,})/)||[])[1]
  assert.ok(pairCode,'install command carries one-time pairing code')
  for(const t of [relayUrl,'/pairing/redeem','只能用一次','x-relay-token','collab_browser_control',
    '--pair','{"action":"help"}','credential.json'])
    assert.ok(clip.includes(t),'install command contains: '+t)
  assert(!clip.includes('dev-test-token'),'install command must not contain server/device token')
  assert(!clip.includes('ctl-test-token'),'install command must not contain controller credential')
  assert(!/浏览器控制凭据:[0-9a-f]{64}/.test(clip),'install command must not contain long-term credential')
  const ctlCfg=JSON.parse(fs.readFileSync(path.join(home,'controller.json'),'utf8'))
  assert(!clip.includes(ctlCfg.token),'install command must not contain internal credential')
  console.log('PASS install command complete (relay url + pairing code + setup, no credential), length='+clip.length)
  const redeem=async code=>{
    const res=await fetch(relayUrl+'/pairing/redeem',{method:'POST',
      headers:{'content-type':'application/json'},body:JSON.stringify({code})})
    return {status:res.status,data:await res.json()}
  }
  const wrongRedeem=await redeem('pair_'+'z'.repeat(43))
  assert.equal(wrongRedeem.status,401,'wrong pairing code rejected')
  const redeemed=await redeem(pairCode)
  assert.equal(redeemed.status,200,'redeem once succeeds: '+JSON.stringify(redeemed.data).slice(0,200))
  const cred=redeemed.data.credential
  assert.match(cred,/^[0-9a-f]{64}$/,'redeemed per-install credential issued')
  assert(!clip.includes(cred),'credential only in redemption response, not in command')
  const secondRedeem=await redeem(pairCode)
  assert.equal(secondRedeem.status,401,'second redeem of same code fails')
  console.log('PASS pairing redeem once + second redeem fails + wrong code fails')
  const http=require('node:http')
  const pageSrv=http.createServer((req,res)=>{res.writeHead(200,{'content-type':'text/html; charset=utf-8'})
    res.end('<html><body><h1>验收页</h1><button onclick="document.body.innerHTML=\'<h1>已点击验收</h1>\'">点我验收</button></body></html>')})
  await new Promise(r=>pageSrv.listen(0,'127.0.0.1',r))
  const pageUrl='http://127.0.0.1:'+pageSrv.address().port+'/'
  const relayCmd=async command=>{
    const res=await fetch(relayUrl+'/command',{method:'POST',
      headers:{'content-type':'application/json','x-relay-token':cred},
      body:JSON.stringify({timeoutSec:30,...command})})
    assert.equal(res.status,200,'relay command http '+command.action)
    return res.json()
  }
  try{
    const help=await relayCmd({action:'help'})
    assert.equal(help.ok,true,'help via redeemed install credential')
    const opened=await relayCmd({member:'MAIN',action:'open',url:pageUrl})
    assert.equal(opened.ok,true,'open via relay: '+JSON.stringify(opened).slice(0,300))
    assert.ok(opened.tabId,'open returns tabId')
    await sleep(1200)
    const st1=await relayCmd({member:'MAIN',tabId:opened.tabId,action:'state'})
    assert.equal(st1.ok,true,'state via relay')
    assert.match(JSON.stringify(st1),/验收页|点我验收/,'state sees acceptance page')
    const clicked=await relayCmd({member:'MAIN',tabId:opened.tabId,action:'click',text:'点我验收'})
    assert.equal(clicked.ok,true,'click via relay: '+JSON.stringify(clicked).slice(0,300))
    await sleep(800)
    const st2=await relayCmd({member:'MAIN',tabId:opened.tabId,action:'state'})
    assert.match(JSON.stringify(st2),/已点击验收/,'click took effect on page')
    console.log('PASS redeemed credential controls built-in browser: help/open/state/click/state')
  }finally{pageSrv.close()}
  relayChild.kill()
  await p.setViewportSize({width:1280,height:900});await sleep(400)
  // 返回协作中心
  await p.getByRole('button',{name:'返回协作中心'}).click();await sleep(400)
  assert.equal(await p.evaluate(()=>document.querySelector('#settingsPage').hidden),true,'back to center')
  console.log('PASS back to center')
  // Esc 关闭设置页
  await p.locator('#settings').click();await sleep(600)
  assert.equal(await p.evaluate(()=>!document.querySelector('#settingsPage').hidden),true)
  await p.keyboard.press('Escape');await sleep(400)
  assert.equal(await p.evaluate(()=>document.querySelector('#settingsPage').hidden),true,'Esc closes settings')
  console.log('PASS Esc close')
  // 移除账号:添加成员后在系统设置成员账号里移除,协作中心不再出现且无恢复入口
  await p.locator('#create').click();await sleep(800)
  // 添加账号先选类型(Muse/ChatGPT/Gemini),选 Muse 后新成员打开,再回协作中心
  await p.getByRole('button',{name:'Muse',exact:true}).click();await sleep(800)
  await p.locator('#center').click();await sleep(500)
  const before=await p.locator('article').count()
  await p.locator('#settings').click();await sleep(600)
  await p.getByRole('button',{name:'成员账号'}).click();await sleep(800)
  await p.locator('.memberChips button').nth(1).click();await sleep(800)
  await p.getByRole('button',{name:'从工作台移除'}).click();await sleep(500)
  await p.getByRole('button',{name:'确认移除'}).click();await sleep(800)
  await p.getByRole('button',{name:'返回协作中心'}).click();await sleep(500)
  assert.equal(await p.locator('article').count(),before-1,'member removed')
  assert.equal(await p.evaluate(()=>!!document.querySelector('#restore')),false,'no restore entry')
  console.log('PASS remove member')
  await electron.close()
  console.log('ALL PASS')
}
main().catch(e=>{console.error(e);process.exit(1)})
