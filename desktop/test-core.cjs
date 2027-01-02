'use strict'
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path')
const {DatabaseSync}=require('node:sqlite')
const {Accounts}=require('./accounts.cjs')
const {remaining,result,video,WEEK}=require('./quota.cjs')
const {due,interval,MIN,HOUR,queue}=require('./schedule.cjs')
const {randomBytes}=require('node:crypto')
const {Vault}=require('./vault.cjs')

// Model the splash, an unrelated image, the hydrated portrait and late animation.
{
 const source=fs.readFileSync(path.join(__dirname,'portrait-preload.cjs'),'utf8')
 const origin='https://muse.ai',captured=[]
 for(const account of ['a','b']){
   let load,painted
   const document={
     addEventListener(type,fn){if(type==='load')load=fn},
     createElement:()=>({getContext:()=>({drawImage(img){painted=img.currentSrc}}),toDataURL:()=>painted})
   }
   require('node:vm').runInNewContext(source,{document,location:{origin},process:{isMainFrame:true},
     setTimeout(){},require:()=>({ipcRenderer:{send:(_,data)=>captured.push(data)}})})
   const image=(currentSrc,unrelated=false)=>load({target:{
     tagName:'IMG',currentSrc,naturalWidth:1600,naturalHeight:1600,
     closest:s=>s.includes('article')?unrelated:true,getBoundingClientRect:()=>({width:128,height:128})
   }})
   image(origin+'/splash');image('blob:'+origin+'/chat',true);image('blob:https://other.invalid/image')
   image('blob:'+origin+'/'+account);image('blob:'+origin+'/late')
 }
 assert.deepEqual(captured,['blob:'+origin+'/a','blob:'+origin+'/b'])
 console.log('PASS static Muse portraits ignore shared splash, unrelated and late layers')
}
const now=Date.now()
async function suite(home){
 const {Downloads,unique,ordinary,filename}=require('./downloads.cjs')
 const {AccountAlerts}=require('./alerts.cjs')
 const {parseUsage,parseWham,parseGeminiUsage}=require('./quota.cjs')
 const {providerName,cleanUserName,parseAccountLabel}=require('./providers.cjs')
 assert.equal(parseUsage(['使用情况','重置时间：12月28日 12:30','已使用 77%']).reset,'12月28日 12:30')
 assert.equal(parseWham({rate_limit:{primary_window:{used_percent:24,limit_window_seconds:18000,reset_at:1798700000},secondary_window:{used_percent:50,limit_window_seconds:604800,reset_at:1799000000}}}).fiveHour,24)
 assert.equal(parseWham({rate_limit:{primary_window:{used_percent:24,limit_window_seconds:18000},secondary_window:{used_percent:50,limit_window_seconds:604800}}}).week,50)
 assert.deepEqual(parseGeminiUsage('Current usage: 12% used · Resets at 4:22 p.m.\nWeekly limit: 34% used · Resets November 16 at 7:22 a.m.'),{fiveHour:12,fiveReset:'4:22 p.m.',week:34,reset:'November 16 at 7:22 a.m.'})
 assert.equal(providerName('chatgpt',[{id:'a',type:'chatgpt'},{id:'b',type:'gemini'},{id:'c',type:'chatgpt'}],'c'),'ChatGPT02')
 assert.equal(providerName('gemini',[{id:'b',type:'gemini'}],'b'),'Gemini01')
assert.equal(cleanUserName('  Leo Li '),'Leo Li')
assert.equal(cleanUserName('leo@example.com'),'')
assert.equal(cleanUserName('ChatGPT'),'')
assert.equal(cleanUserName('12345'),'')
assert.deepEqual(parseAccountLabel('Google 账号：张三 (zhang@example.com)'),{name:'张三',email:'zhang@example.com'})
assert.deepEqual(parseAccountLabel('Google Account: Leo Li (leo@example.com)'),{name:'Leo Li',email:'leo@example.com'})
assert.equal(parseAccountLabel('设置'),null)
// 统一窗口:窗口选择只按所有权,永不按成员分窗;远程页 drag 中和单一入口。
{
 const wb=require('node:fs').readFileSync(require('node:path').join(__dirname,'workbench.cjs'),'utf8')
 assert.ok(!wb.includes('aiMemberId'),'browser window must not be keyed by member')
 assert.ok(wb.includes("list.filter(b=>auto?b.owner==='ai':b.owner!=='ai')"),'one shared window per ownership class')
 assert.ok(wb.includes('installRemoteDragGuard()'),'remote drag guard installed')
 const ses=require('node:fs').readFileSync(require('node:path').join(__dirname,'sessions.cjs'),'utf8')
 assert.ok(ses.includes("'-webkit-app-region:initial!important'")||ses.includes('-webkit-app-region:initial!important'),'drag neutralized to initial')
 const bj=require('node:fs').readFileSync(require('node:path').join(__dirname,'browser.js'),'utf8')
 assert.ok(!bj.includes('who.textContent=t.member'),'tab identity is avatar, not text capsule')
 // V1.7.48:卡片网站 Logo 角标单一数据源;Gemini 只认用户照片、
 // 旧圆环 provider-v1 作废、默认头像不存。
 const wsj=require('node:fs').readFileSync(require('node:path').join(__dirname,'workspace.js'),'utf8')
 assert.ok(wsj.includes("const SITE_BADGE={muse:'assets/icon-white.png',chatgpt:'assets/chatgpt.png',gemini:'assets/gemini.png'}"),'site badge single source')
 const rd=require('node:fs').readFileSync(require('node:path').join(__dirname,'reader.cjs'),'utf8')
 assert.ok(rd.includes('isPhoto')&&rd.includes('default-user')&&rd.includes('avatarNone'),'gemini photo-only selection')
 assert.ok(!rd.includes("const img=b.querySelector&&b.querySelector('img')"),'gemini no first-img ring')
 assert.ok(wb.includes("kind==='provider-v2'")&&wb.includes('provider-v2-none'),'gemini avatar kind v2 invalidation')
 console.log('PASS provider identity names, unified browser window, remote drag guard wiring')
}
 const manager=new Downloads(home,home,{},()=>{})
 assert.equal(manager.state().ask,true)
 manager.configure({ask:false})
 assert.equal(new Downloads(home,home,{},()=>{}).state().ask,false)
 assert.equal(filename('../data/report.txt'),'report.txt')
 assert.equal(filename('CON.txt'),'_CON.txt')
 assert(!ordinary('report.exe'))
 assert.equal(unique(home,'X.jpg',new Set([path.join(home,'x.jpg').toLowerCase()])),path.join(home,'X (1).jpg'))
 assert.throws(()=>manager.configure({folder:path.join(home,'missing'),ask:false}))
 const shown=[],activated=[]
 const alerts=new AccountAlerts({enabled:id=>id!=='off',focus:id=>activated.push(id),show:(id,kind,click)=>shown.push(click)})
 for(const id of ['a','a','b','off'])alerts.receive(id,'message')
 assert.equal(shown.length,2)
 alerts.dismiss('a');shown[0]();shown[1]();shown[1]()
 assert.deepEqual(activated,['b'])
 console.log('PASS folder persistence, filename collisions, alert suppression, stale click and reset time')
 const old=path.join(home,'manual.sqlite3')
 const db=new DatabaseSync(old)
 db.exec("create table members(id text, alias text); insert into members values('MAIN','主'),('B','二'); create table tasks(target text);insert into tasks values('B')")
 db.close()
 const initial=fs.readFileSync(old)
 fs.writeFileSync(path.join(home,'usage.json'),JSON.stringify({MAIN:{week:0},B:{week:87,video:{start:1,due:2}}}))
 let store=new Accounts(home)
 const [a,b]=store.list()
 assert.notEqual(a.id,b.id)
 assert.equal(a.partition,'persist:workspace-main')
 assert.equal(b.partition,'persist:workspace-b')
 assert.equal(b.snapshot.week,87)
 assert.equal(b.snapshot.video.start,1)
 assert.throws(()=>store.hide(a,true))
 store.hide(b,true)
 const added=store.add()
 assert(![a.partition,b.partition].includes(added.partition))
 store.hide(b,false)
 store.save(b,b.snapshot,'sample')
 assert.equal(store.save(b,b.snapshot,'sample'),false)
 store.close()
 store=new Accounts(home)
 const [x,y,z]=store.list()
 assert.deepEqual([x.id,y.id,z.id],[a.id,b.id,added.id])
 assert.equal('alias' in y,false,'remark alias not exposed')
 assert.equal(y.avatar,'sample')
 assert.equal(z.avatar,null)
 assert(initial.equals(fs.readFileSync(old)))
 store.close()
 console.log('PASS migration, restart, no remark alias, archived account, partition and old data')
 // Empty-account cleanup: added-then-closed leaves no card; logged-in safe.
 store=new Accounts(home)
 const pend=store.add()
 assert.equal(store.isEmpty(pend),true)
 assert.equal(store.removeEmpty(pend),true,'pending empty removed on close')
 assert(!store.list().some(m=>m.id===pend.id))
 const legacyEmpty=store.add()
 store.db.prepare('UPDATE accounts SET pending=0 WHERE uuid=?').run(legacyEmpty.id)
 const prepared=store.add()
 store.db.prepare('UPDATE accounts SET pending=0,alias=? WHERE uuid=?').run('旧备注',prepared.id)
 const logged=store.add()
 store.save(logged,{state:'已登录',email:'x@example.invalid',at:now})
 assert.equal(logged.pending,0,'identity clears pending')
 const removed=store.cleanupEmpty()
 assert(removed.includes(legacyEmpty.id),'legacy empty cleaned at startup')
 assert(removed.includes(prepared.id),'old remark does not keep empty account')
 assert(!removed.includes(logged.id)&&!removed.includes(a.id),'logged-in and main kept')
 store.close()
 console.log('PASS empty account cleanup: pending close, legacy empty, logged-in safe')
 const m={snapshot:{at:now-6*MIN,avatarChecked:now},lastActivity:now}
 assert.equal(interval(m,now),10*MIN)
 assert.equal(due(m,now).quota,false)
 assert.equal(due(m,now,'complete').quota,true)
 m.snapshot.at=now-4*MIN
 assert.equal(due(m,now,'complete').quota,false)
 assert.equal(due(m,now+6*MIN).quota,true)
 assert.equal(interval(m,now+HOUR),6*HOUR)
 assert.deepEqual(due(m,now+HOUR),{quota:false,identity:true,manual:false})
 assert.equal(due(m,now+6*HOUR).quota,true)
 Object.assign(m.snapshot,{checked:now,failures:2})
 assert.equal(due(m,now+11*MIN).quota,false)
 assert.equal(due(m,now,'manual').quota,true)
 let runs=0
 const q=queue(async()=>{runs++;await new Promise(r=>setTimeout(r,10))},()=>{})
 for(let i=0;i<20;i++)q.push(a.id,{quota:true,identity:true})
 await new Promise(r=>setTimeout(r,600))
 assert.equal(runs,1);q.stop()
 console.log('PASS activity, idle, completion, identity, backoff, manual and merge')
 const evt={live:true,time:now,seconds:8,state:'completed',source:'generated',id:'one'}
 let v=video(null,'fresh',now)
 assert.equal(remaining(v),100)
 for(const patch of [{live:false},{seconds:NaN},{time:now-1000},{state:'failed'},{source:'upload'},{id:''}])assert.equal(result(v,{...evt,...patch}),v)
 v=result(v,evt)
 assert.equal(remaining(v),null)
let nv=result(null,evt);assert.equal(nv.confirmed,now);assert.equal(nv.seconds,evt.seconds);assert.equal(remaining(nv),null)
 assert.equal(result(v,evt),v)
 for(let i=1;i<4;i++)v=result(v,{...evt,id:'first'+i})
 v=video(v,'auto',now+100,now+100)
 assert.equal(remaining(v),0)
 assert.equal(remaining(v,v.due),null)
 v=video(v,'fresh',now+200,now+200)
 for(const [i,pct] of [75,50,25,25].entries()){
   v=result(v,{...evt,id:'next'+i,time:now+300},now+300)
   assert.equal(remaining(v,now+300),pct)
 }
 console.log('PASS calibrated five bands, no history, failures, uploads, missing evidence or duplicate results')
 const fake={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(Buffer.from(s).map(b=>b^0x5a)),decryptString:b=>Buffer.from(b).map(x=>x^0x5a).toString()}
 fs.writeFileSync(path.join(home,'vault-v1.bin'),'legacy')
 // Legacy per-member Muse credential migrates into generic site store.
 const legacyCred={login:'unit@example.invalid',password:randomBytes(18).toString('hex')}
 const siteCred={login:'site@example.invalid',password:randomBytes(18).toString('hex')}
 fs.writeFileSync(path.join(home,'vault-v2.bin'),fake.encryptString(JSON.stringify({version:2,items:{[a.id]:legacyCred},sites:{[a.id]:{'https://x.com':[{...siteCred,updated:1}]}},never:{}})))
 const vault=new Vault(home,fake)
 assert(!fs.existsSync(path.join(home,'vault-v1.bin')))
 assert(fs.existsSync(path.join(home,'vault-v1.bin.bak-20261223-取消密码前')))
 assert(fs.existsSync(path.join(home,'vault-v2.bin.bak-pre-unify')),'pre-unify backup kept')
 const list=vault.siteList(a.id)
 assert(list.some(x=>x.origin==='https://muse.ai'&&x.login===legacyCred.login),'muse cred migrated as muse.ai site entry')
 assert(list.some(x=>x.origin==='https://x.com'&&x.login===siteCred.login),'existing site password preserved')
 assert.equal(vault.siteGet(a.id,'https://muse.ai',legacyCred.login).password,legacyCred.password)
 assert.equal(vault.siteGet(b.id,'https://muse.ai'),null,'per-member isolation kept')
 assert.deepEqual(new Vault(home,fake).siteList(a.id).length,2,'migration idempotent on restart')
 const buf=fs.readFileSync(vault.file)
 for(const secret of [legacyCred.login,legacyCred.password,siteCred.password])assert(!buf.includes(secret))
 vault.siteRemove(a.id,'https://muse.ai',legacyCred.login)
 assert.equal(vault.siteGet(a.id,'https://muse.ai'),null)
 assert.throws(()=>new Vault(home,{isEncryptionAvailable:()=>false}).siteSave(a.id,'https://muse.ai',legacyCred))
 // 成员后台节流:默认开启(旧行为),旧存档无此键/非法值都归一为开启,用户关闭后保留。
 const {GENERAL_DEFAULTS,normalizeGeneral,setGeneral}=require('./app-settings.cjs')
 assert.equal(GENERAL_DEFAULTS.memberThrottle,true,'member throttle defaults on')
 assert.equal(normalizeGeneral(null).memberThrottle,true,'missing settings default on')
 assert.equal(normalizeGeneral({theme:'dark'}).memberThrottle,true,'legacy archive without key defaults on')
 assert.equal(normalizeGeneral({memberThrottle:false}).memberThrottle,false,'user off retained')
 assert.equal(normalizeGeneral({memberThrottle:'off'}).memberThrottle,true,'invalid value falls back on')
 assert.equal(setGeneral({memberThrottle:true},'memberThrottle',false).memberThrottle,false,'set off')
 assert.equal(setGeneral({memberThrottle:false},'memberThrottle',true).memberThrottle,true,'set on')
 assert.throws(()=>setGeneral({},'memberThrottle','yes'),'non-boolean rejected')
 console.log('PASS member background throttle setting: default on, legacy/invalid normalize, toggle persists')
 // 成员视图统一管理器:放置计划/错峰建页/层级/防抖/净零取消/退出触发。
 {
  const {MemberViewManager,planPlacements}=require('./member-views.cjs')
  const B={x:0,y:42,width:1000,height:800}
  const ms=[{id:'a',loggedIn:true,exists:true},{id:'b',loggedIn:true,exists:false},
   {id:'c',loggedIn:false,exists:false},{id:'d',loggedIn:true,exists:false}]
  let plan=planPlacements({members:ms,activeId:null,throttleOn:false,closedByUser:new Set(['d']),bounds:B})
  assert.deepEqual(plan.map(p=>[p.id,p.create,p.attached,p.visible,p.bounds.x]),
   [['a',false,true,true,1000],['b',true,true,true,1000],['c',false,false,true,0],['d',false,false,true,0]],
   'keepalive center: logged-in attached+visible under shell (offset), login-needed/user-closed not created')
  plan=planPlacements({members:ms,activeId:'a',throttleOn:false,closedByUser:new Set(),bounds:B})
  assert(plan.every(p=>p.visible&&p.bounds.x===0),'keepalive with active: all visible stacked at member bounds')
  assert.equal(plan[0].layer,'top')
  plan=planPlacements({members:ms,activeId:'a',throttleOn:true,closedByUser:new Set(),bounds:B})
  assert.deepEqual(plan.map(p=>[p.attached,p.throttling,p.create]),
   [[true,true,false],[false,true,false],[false,true,false],[false,true,false]],
   'throttle on: only active attached, backgrounds detached+throttled, none created')
  // 管理器行为:假视图/假时钟
  const timers=new Map();let seq=0,now=0
  const fakeSet=(fn,ms)=>{const id=++seq;timers.set(id,{fn,at:now+ms});return id}
  const fakeClear=id=>timers.delete(id)
  const advance=ms=>{now+=ms;for(const [id,t] of [...timers])if(t.at<=now){timers.delete(id);t.fn()}}
  const ops=[];const children=[]
  const host={isDestroyed:()=>false,contentView:{
   addChildView:(v,i)=>{ops.push(['add',v.id,i]);children.splice(i??children.length,0,v.id)},
   removeChildView:v=>{ops.push(['remove',v.id]);const i=children.indexOf(v.id);if(i>=0)children.splice(i,1)}}}
  const members=[{id:'a'},{id:'b'},{id:'c'}]
  let desired=false;const appliedLog=[]
  const mgr=new MemberViewManager({host:()=>host,members:()=>members,
   isLoggedIn:m=>m.id!=='c',desiredThrottle:()=>desired,bounds:()=>B,
   onAppliedThrottle:on=>appliedLog.push(on),
   setTimeout:fakeSet,clearTimeout:fakeClear,
   createView:(m,{throttling})=>{ops.push(['create',m.id,throttling]);return {id:m.id,
    setVisible:v=>ops.push(['visible',m.id,v]),setBounds:b=>ops.push(['bounds',m.id,b.x]),
    webContents:{isDestroyed:()=>false,setBackgroundThrottling:t=>ops.push(['throttle',m.id,t]),
     focus:()=>ops.push(['focus',m.id]),stopFindInPage:()=>{},close:()=>ops.push(['close',m.id])}}}})
  mgr.start()
  assert.deepEqual([...mgr.views.keys()],['a'],'stagger: first keepalive page created immediately')
  advance(300)
  assert.deepEqual([...mgr.views.keys()],['a','b'],'stagger: next page after interval, login-needed never')
  assert.deepEqual(children,['a','b'],'keepalive pages attached under shell')
  assert(!ops.some(o=>o[0]==='visible'&&o[2]===false),'member views never setVisible(false)')
  mgr.select(members[1])
  assert.deepEqual(children,['a','b'],'active member on top, background visible beneath')
  assert(ops.some(o=>o[0]==='bounds'&&o[1]==='a'&&o[2]===0),'background back to member bounds under active')
  mgr.showShell()
  assert(ops.filter(o=>o[0]==='bounds').at(-1).join()===['bounds','b',1000].join(),'shell top: pages offset under shell, same size')
  // 防抖:切到开启只登记,5 秒内不动页面;切回原值净零取消
  const opsBefore=ops.length
  desired=true;mgr.desiredChanged()
  assert.equal(mgr.pending,true);advance(4999)
  assert.equal(mgr.appliedThrottle,false,'pending not applied before debounce/exit')
  assert.equal(ops.length,opsBefore,'no page churn while pending')
  desired=false;mgr.desiredChanged();advance(10000)
  assert.equal(mgr.pending,false);assert.equal(ops.length,opsBefore,'net-zero toggle cancels with zero page churn')
  assert.deepEqual(appliedLog,[],'net-zero never applies')
  // 退出设置触发:立即应用开启 -> 后台 detach+节流,页面不销毁
  desired=true;mgr.desiredChanged();mgr.applyPending()
  assert.equal(mgr.appliedThrottle,true);assert.deepEqual(children,[],'throttle on detaches backgrounds in center')
  assert.equal(mgr.views.size,2,'views retained, not destroyed')
  assert(ops.some(o=>o[0]==='throttle'&&o[2]===true),'background throttling restored on apply')
  // 5 秒防抖触发:切回关闭,到期自动应用 -> 重新挂载保活
  desired=false;mgr.desiredChanged();advance(5000)
  assert.equal(mgr.appliedThrottle,false);assert.deepEqual(children,['a','b'],'debounce expiry reapplies keepalive')
  assert.deepEqual(appliedLog,[true,false],'applied transitions notified once each')
  // 用户关闭的标签不自动重建;再次应用保活(开关往返)后恢复
  mgr.close('b');assert.deepEqual(children,['a'])
  mgr.memberStateChanged();advance(1000)
  assert(!mgr.views.has('b'),'user-closed tab not auto-recreated while keepalive')
  desired=true;mgr.desiredChanged();mgr.applyPending()
  desired=false;mgr.desiredChanged();mgr.applyPending();advance(300)
  assert(mgr.views.has('b'),'toggling keepalive back on restores user-closed tab')
  console.log('PASS member view manager: plan/stagger/stacking/debounce/net-zero/exit-apply/user-closed')
 }
 console.log('PASS unified vault: legacy muse cred migrated to muse.ai site entry, isolation, backup, no plaintext')
}
const home=fs.mkdtempSync(path.join(__dirname,'tmp-core-'))
suite(home).catch(e=>{console.error(e.name,e.stack.split('\n').find(s=>s.includes('test-core.cjs')));process.exitCode=1})
.finally(()=>{if(path.dirname(home)===__dirname&&path.basename(home).startsWith('tmp-core-'))fs.rmSync(home,{recursive:true,maxRetries:3})})
