'use strict'
// 成员后台节流/保活隔离验证(统一视图管理器):
// 节流关闭时启动错峰预建全部已登录成员页(从未点开也建、需登录的不建),
// 后台页 attached+visible 叠在顶层之下(协作中心时偏置于 shell 之下),
// visibilityState=visible、定时器/rAF 不被节流。开关切换防抖:只保存,
// 退出设置页或 5 秒后应用,切回原值净零取消;应用开启后后台 detach+
// 节流且不销毁页面,再关闭恢复保活不重复建页。
const {_electron}=(()=>{try{return require('playwright')}catch{return require('playwright-core')}})()
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict')
const {Accounts}=require('./accounts.cjs')
const home=fs.mkdtempSync(path.join(__dirname,'tmp-keepalive-'))
fs.writeFileSync(path.join(home,'.isolated-test'),'')
const shotDir=process.env.KEEPALIVE_SHOT_DIR||path.join(__dirname,'验收','2026-12-31-成员后台节流')
fs.mkdirSync(shotDir,{recursive:true})
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
// 预置:MAIN/B 已登录,C 需登录;节流关闭,协作中心模式(不点开任何成员)。
{
  const db=new Accounts(home)
  const list=db.list()
  const main=list.find(m=>m.code==='MAIN'),b=list.find(m=>m.code==='B')
  db.save(main,{state:'已登录',name:'成员甲',email:'a@example.invalid',at:Date.now()})
  db.save(b,{state:'已登录',name:'成员乙',email:'b@example.invalid',at:Date.now()})
  const c=db.add('muse')
  db.save(c,{state:'需登录',email:'c@example.invalid'})
  db.close()
  fs.writeFileSync(path.join(home,'ui-state.json'),JSON.stringify(
    {opened:[],activeId:null,mode:true,urls:{},settings:{memberThrottle:false}}))
}
async function main(){
  const electron=await _electron.launch({executablePath:path.join(__dirname,'node_modules/electron/dist/electron.exe'),
    args:[path.join(__dirname,'workbench.cjs'),'--ui-test'],env:{...process.env,LAB_HOME:home,LAB_DIALOG_RESPONSE:'0'},timeout:30000})
  let p
  for(let i=0;i<80&&!p;i++){p=electron.windows().find(w=>w.url().endsWith('/workspace.html'));if(!p)await sleep(100)}
  assert(p,'workspace');p.setDefaultTimeout(10000)
  await sleep(1500)
  const allUrls=()=>electron.evaluate(({webContents})=>webContents.getAllWebContents().map(w=>w.getURL()))
  const memberViews=()=>electron.evaluate(({webContents})=>webContents.getAllWebContents()
    .filter(w=>w.getURL().startsWith('data:text/html'))
    .map(w=>({url:decodeURIComponent(w.getURL()),
      throttling:typeof w.getBackgroundThrottling==='function'?w.getBackgroundThrottling():null})))
  let views=await memberViews()
  for(let i=0;i<20&&views.length<2;i++){await sleep(250);views=await memberViews()}
  console.log('VIEWS_AT_START',JSON.stringify(views),'ALL',JSON.stringify(await allUrls()))
  assert.equal(views.length,2,'keepalive pre-creates views for both logged-in members, none for login-needed')
  assert(views.some(v=>v.url.includes('MAIN'))&&views.some(v=>v.url.includes(' B')||v.url.endsWith('B</p>')),
    'MAIN and B views exist without being opened: '+JSON.stringify(views))
  if(views[0].throttling!==null)
    assert(views.every(v=>v.throttling===false),'background throttling off for keepalive views')
  console.log('PASS keepalive pre-creates logged-in member views at startup')
  // 后台页定时器实测:100ms 间隔,2.1 秒应跑约 21 次(节流时约 2 次)。
  const tick=async reset=>electron.evaluate(async ({webContents},reset)=>{
    const wc=webContents.getAllWebContents().find(w=>decodeURIComponent(w.getURL()).includes('MAIN'))
    if(!wc)return -1
    if(reset)await wc.executeJavaScript('window.__n=0;clearInterval(window.__t);window.__t=setInterval(()=>window.__n++,100);1')
    return wc.executeJavaScript('({n:window.__n||0,vis:document.visibilityState,hidden:document.hidden})')
  },reset)
  await tick(true);await sleep(2100)
  const fast=(await tick(false)).n
  console.log('TICKS_KEEPALIVE',fast)
  assert(fast>=12,'background timers unthrottled while keepalive: '+fast)
  console.log('PASS background member page timers run unthrottled')
  // 通用设置:开关关闭态+注释可见,截图留档
  await p.locator('#center').click();await sleep(400)
  await p.locator('#settings').click();await sleep(600)
  await p.getByRole('button',{name:'通用'}).click();await sleep(800)
  assert.equal(await p.getByLabel('成员后台节流').isChecked(),false,'switch shows persisted off')
  const generalText=await p.evaluate(()=>document.querySelector('#settingsPage').textContent)
  assert(generalText.includes('成员后台节流')&&generalText.includes('持续保活'),'annotation visible')
  await p.getByLabel('成员后台节流').scrollIntoViewIfNeeded();await sleep(400)
  await p.screenshot({path:path.join(shotDir,'01-通用设置-成员后台节流.png')})
  console.log('PASS general settings switch + annotation, screenshot saved')
  const placements=()=>electron.evaluate(({BrowserWindow})=>{
    const win=BrowserWindow.getAllWindows().find(w=>!w.isDestroyed()&&w.webContents.getURL().endsWith('/workspace.html'))
    return win.contentView.children.map(v=>({url:decodeURIComponent(v.webContents.getURL()),
      bounds:v.getBounds(),visible:typeof v.getVisible==='function'?v.getVisible():null}))
  })
  let placed=await placements()
  console.log('PLACED_CENTER',JSON.stringify(placed))
  assert.equal(placed.length,2,'keepalive pages attached under shell in center')
  assert(placed.every(v=>v.visible!==false),'keepalive pages visible, never hidden')
  assert(placed.every(v=>v.bounds.x>=v.bounds.width&&v.bounds.width>0),
    'center: pages offset under shell at full size, center not covered')
  console.log('PASS keepalive stacking under shell (attached+visible, full size)')
  // 防抖+净零:切到开启只保存不应用;切回关闭后退出设置,页面零扰动
  await p.getByLabel('成员后台节流').click();await sleep(600)
  let uiState=JSON.parse(fs.readFileSync(path.join(home,'ui-state.json'),'utf8'))
  assert.equal(uiState.settings.memberThrottle,true,'throttle on persisted immediately')
  views=await memberViews()
  assert(views.every(v=>v.throttling===false),'pending: not applied while still in settings')
  await p.getByLabel('成员后台节流').click();await sleep(400)
  await p.getByRole('button',{name:'返回协作中心'}).click();await sleep(600)
  views=await memberViews();placed=await placements()
  assert.equal(views.length,2,'net-zero keeps views')
  assert(views.every(v=>v.throttling===false)&&placed.length===2,'net-zero toggle: no page churn on exit')
  console.log('PASS debounce pending + net-zero cancel')
  // 退出设置触发应用:切到开启后返回协作中心 -> 后台 detach+节流,不销毁
  await p.locator('#settings').click();await sleep(600)
  await p.getByRole('button',{name:'通用'}).click();await sleep(600)
  await p.getByLabel('成员后台节流').click();await sleep(400)
  await p.getByRole('button',{name:'返回协作中心'}).click();await sleep(800)
  views=await memberViews();placed=await placements()
  assert.equal(views.length,2,'views kept (not destroyed) after throttle on applied')
  assert(views.every(v=>v.throttling===true),'settings-exit applies throttle on')
  assert.equal(placed.length,0,'throttle on: background pages detached in center')
  console.log('PASS settings-exit applies throttle on without destroying views')
  // 5 秒防抖触发:切回关闭后留在设置页,到期自动应用保活
  await p.locator('#settings').click();await sleep(600)
  await p.getByRole('button',{name:'通用'}).click();await sleep(600)
  await p.getByLabel('成员后台节流').click();await sleep(600)
  views=await memberViews()
  assert(views.every(v=>v.throttling===true),'pending off not applied immediately')
  await sleep(5600)
  views=await memberViews();placed=await placements()
  uiState=JSON.parse(fs.readFileSync(path.join(home,'ui-state.json'),'utf8'))
  assert.equal(uiState.settings.memberThrottle,false,'throttle off persisted')
  assert.equal(views.length,2,'no duplicate views after debounce apply')
  assert(views.every(v=>v.throttling===false),'5s debounce applies keepalive while in settings')
  assert.equal(placed.length,2,'keepalive pages re-attached visible')
  console.log('PASS 5s debounce applies keepalive without duplicates')
  await p.getByRole('button',{name:'返回协作中心'}).click();await sleep(500)
  // 保活下切换到后台成员:其置顶,另一页 visible 叠在其下同 bounds;回中心偏置 shell 之下
  const model=await p.evaluate(async()=>desk.command({op:'accounts'}))
  const bId=model.members.find(m=>m.code==='B').id
  await p.evaluate(async id=>desk.command({op:'select',id}),bId);await sleep(600)
  views=await memberViews();placed=await placements()
  console.log('PLACED_SELECT_B',JSON.stringify(placed))
  assert.equal(views.length,2,'select reuses keepalive view')
  assert.equal(placed.length,2,'both pages attached when member active')
  assert(placed.every(v=>v.visible!==false&&v.bounds.x===0),'background visible stacked under active at member bounds')
  assert(placed.at(-1).url.includes(' B')||placed.at(-1).url.endsWith('B</p>'),'active member is topmost')
  const bgState=await electron.evaluate(async ({webContents})=>{
    const wc=webContents.getAllWebContents().find(w=>decodeURIComponent(w.getURL()).includes('MAIN'))
    return wc.executeJavaScript('({vis:document.visibilityState,hidden:document.hidden})')})
  assert.equal(bgState.vis,'visible','background page reports visible under active')
  await p.evaluate(async()=>desk.command({op:'center'}));await sleep(400)
  views=await memberViews();placed=await placements()
  assert.equal(views.length,2,'back to center keeps views alive')
  assert(placed.every(v=>v.bounds.x>=v.bounds.width),'back to center: pages under shell again')
  console.log('PASS select/center stacking via unified manager')
  await electron.close()
  console.log('ALL PASS')
}
main().catch(e=>{console.error(e);process.exit(1)})
