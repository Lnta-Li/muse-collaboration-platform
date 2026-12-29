const { _electron }=require('playwright')
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict')
const {parseUsage,video,exhausted,WEEK}=require('./quota.cjs')
assert.equal(parseUsage(['使用情况','免费版','已使用 0%']).week,0)
assert.equal(parseUsage(['Usage','Free','83% used','Extra usage','0% used']).bonus,0)
assert.equal(parseUsage(['使用情况','加载中']),null)
assert(exhausted('你已用完本周的视频生成额度'))
assert(!exhausted('你的视频生成额度即将用完'))
assert(!exhausted('本周免费额度已用完'))
const now=Date.now(),v=video(null,'auto',now)
assert.equal(video(v,'auto',now+200,now+200).due,now+WEEK)
assert.equal(video(v,'clear',now).start,undefined)
console.log('PASS percentages, unknown, video detection and fixed 7-day anchor')
const login='example@example.invalid',password=require('node:crypto').randomBytes(20).toString('hex')
fs.mkdirSync(path.join(__dirname,'.cache'),{recursive:true})
const home=fs.mkdtempSync(path.join(__dirname,'tmp-ui-'))
fs.writeFileSync(path.join(home,'.isolated-test'),'')
async function round(reopen){
 const electron=await _electron.launch({executablePath:path.join(__dirname,'node_modules/electron/dist/electron.exe'),
    args:[path.join(__dirname,'workbench.cjs'),'--ui-test'],env:{...process.env,LAB_HOME:home},timeout:18000})
 try{
 const p=await electron.firstWindow()
 p.setDefaultTimeout(8000)
 p.on('pageerror',e=>console.log(e.message))
 const button=name=>p.getByRole('button',{name,exact:true})
 const click=async name=>{await button(name).click();await p.waitForFunction(()=>!busy)}
 const view=async id=>assert(await electron.evaluate(async({BrowserWindow},id)=>{
   const child=BrowserWindow.getAllWindows().find(w=>w.isVisible()).contentView.children[0]
   for(let n=0;n<40&&!child.webContents.getURL();n++)await new Promise(r=>setTimeout(r,50))
   return child.getBounds().y===42&&decodeURIComponent(child.webContents.getURL()).includes('workspace '+id+'</p>')
 },id))
 await p.locator('nav .chosen').waitFor()
 // 重开恢复上次状态：第一轮结尾打开 3 标签并激活新账号 D
 if(reopen)assert.equal(await p.locator('nav .tab').count(),3)
 await view(reopen?'D':'MAIN')
 if(!reopen){
   await electron.evaluate(({BrowserWindow})=>{
     const wc=BrowserWindow.getAllWindows().find(w=>w.isVisible()).contentView.children[0].webContents
     for(const type of ['keyDown','keyUp'])wc.sendInputEvent({type,keyCode:'F',modifiers:['control']})
   })
   await p.getByLabel('页内查找').fill('Offline')
   await p.locator('#pageFind small').getByText('1/1').waitFor()
   await click('关闭查找')
   console.log('PASS main tab find and close')
 }
 assert(await electron.evaluate(async({BrowserWindow,session},again)=>{
   const a=session.fromPartition('persist:workspace-main')
   const b=session.fromPartition('persist:workspace-b')
   const url='https://example.invalid/',name='testPartitionMarker'
   if(!again){
     for(const [s,value] of [[a,'one'],[b,'two']]){
       await s.cookies.set({url,name,value,expirationDate:Date.now()/1000+3600})
       await s.cookies.flushStore()
     }
   }
   return (await a.cookies.get({url,name}))[0]?.value==='one'&&(await b.cookies.get({url,name}))[0]?.value==='two'
 },reopen))
 console.log('PASS isolated synthetic markers',reopen?'after restart':'before restart')
 await click('协作中心')
 const card=p.locator('article').first()
 if(reopen)assert.equal(await p.locator('#grid').getAttribute('data-size'),'small')
 else{
   const widths=[]
   for(const size of ['大','中','小']){
     await click(size+'卡片')
     widths.push(await card.locator('.track').first().evaluate(e=>e.offsetWidth))
   }
   assert(widths[0]>widths[1]&&widths[1]>widths[2])
   assert.deepEqual(await p.evaluate(()=>[0,50,100].map(x=>{
     const el=document.createElement('div');el.style.color=quotaColor(x);return el.style.color
   })),['rgb(222, 76, 83)','rgb(226, 149, 55)','rgb(27, 166, 123)'])
   assert(await p.evaluate(()=>{
     const box=document.createElement('div')
     document.body.append(box)
     const draw=metric(box,'本周','week','fixture')
     const [base,bar]=box.querySelectorAll('circle')
     const track=getComputedStyle(base).stroke
     for(const value of [100,3,0,null,50,0]){
       draw(value,'','')
       if(getComputedStyle(base).stroke!==track||getComputedStyle(base).strokeDasharray!=='none')return false
       if(value?getComputedStyle(bar).stroke!==quotaColor(value):getComputedStyle(bar).stroke!=='none'||getComputedStyle(bar).visibility!=='hidden')return false
     }
     box.remove();return true
   }))
   assert.deepEqual(await p.evaluate(()=>[0,.01,12,24,147].map(h=>countdown(h*3600000,false,0))),['到期待核实','1小时后重置','12小时后重置','1天后重置','6天后重置'])
   console.log('PASS quota colors, countdown thresholds and card sizes')
 }
 const waitAction=()=>p.waitForFunction(()=>!busy)
 const submitted=async()=>{for(let i=0;i<40;i++){
  if(await electron.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].contentView.children[0]?.webContents.getTitle()==='fixture-ok'))return
  await p.waitForTimeout(150)
 }throw Error('offline sign-in did not complete')}
 if(reopen){
   assert.equal(await p.locator('article').count(),4)
   assert(await card.innerText().then(s=>s.includes('38%')&&s.includes('到期待核实')))
   await card.getByLabel('校正视频记录').click()
   await p.locator('select').selectOption('confirm')
   await click('保存')
   await card.getByText(/可用，余量未知/).waitFor()
   await click('设置')
   assert.equal(await p.getByText(/解锁|设置密码箱/).count(),0)
   await click('隐私与权限')
   assert.equal(await p.locator('.permToggle:checked').count(),9)
   await p.getByRole('checkbox',{name:'通知'}).uncheck()
   await p.waitForFunction(()=>!document.querySelector('[aria-label="通知"]').disabled)
   assert.equal(await p.evaluate(async()=> (await desk.command({op:'permissions'})).notifications),false)
   await click('安全密码箱')
   await p.locator('.vaultRow').last().getByText('登录',{exact:true}).click()
   await waitAction()
   await click('登录')
   await submitted()
   await click('协作中心')
   await click('设置')
   await click('删除')
   await click('删除')
   assert.equal(await p.locator('.vaultRow').getByText('删除',{exact:true}).count(),0)
   const file=path.join(home,'vault-v2.bin'),before=fs.readFileSync(file)
   await click('返回协作中心')
   await p.locator('article').first().getByText('打开',{exact:true}).click()
   await waitAction()
   await p.locator('#add').click()
   await waitAction()
   await p.locator('dialog input').nth(1).fill(login)
   await p.locator('dialog input').nth(2).fill(password)
   await click('登录')
   await click('仅本次登录')
   await submitted()
   assert(before.equals(fs.readFileSync(file)))
   console.log('PASS one-time login unchanged vault')
   console.log('PASS vault restart without master password, re-login and forget')
   console.log('PASS restart and manual video recovery')
   return
 }
 await card.getByLabel('刷新额度').click()
 await card.getByText('38%',{exact:true}).waitFor({timeout:30000})
 const cardText=await card.innerText()
 assert(cardText.includes('25 亿个词元'))
 assert(/约 \d+(天|小时)后重置|到期待核实/.test(cardText),cardText)
 assert(!cardText.includes('重置 · 未知'),cardText)
 await card.locator('img').waitFor()
 assert(await p.evaluate(()=>document.querySelector('nav img').src===document.querySelector('article img').src))
 console.log('PASS avatar synchronized to tab and card')
 await electron.evaluate(async({webContents})=>{
   const wc=webContents.getAllWebContents().find(w=>w.getURL().startsWith('data:text/html'))
   await wc.executeJavaScript("let n=document.createElement('div');n.setAttribute('role','alert');n.textContent='本周视频生成额度已用尽';document.body.appendChild(n);setTimeout(()=>n.remove(),250)")
 })
 await card.getByText(/提示耗尽/).waitFor()
 console.log('PASS short-lived video alert captured')
 await card.getByLabel('校正视频记录').click()
 await p.locator('select').selectOption('fresh')
 await click('保存')
 await electron.evaluate(async({webContents})=>{
   const wc=webContents.getAllWebContents().find(w=>w.getURL().startsWith('data:text/html'))
   await wc.executeJavaScript(`(async()=>{
     // Construct a tiny, silent 8-second WebM from a canvas VP8 frame.
     const canvas=document.createElement('canvas')
     canvas.width=canvas.height=32
     const bytes=Array.from(atob(canvas.toDataURL('image/webp').split(',')[1]),c=>c.charCodeAt(0))
     const frame=bytes.slice(20,20+bytes[16]+256*bytes[17])
     const tag=(id,...data)=>{
       const body=data.flat(),size=body.length
       return [...id.match(/../g).map(x=>parseInt(x,16)),64+(size>>8),size&255,...body]
     }
     const str=x=>Array.from(x,c=>c.charCodeAt(0))
     const header=tag('1a45dfa3',tag('4282',str('webm')),tag('4287',2),tag('4285',2))
     const info=tag('1549a966',tag('2ad7b1',15,66,64),tag('4489',69,250,0,0),tag('4d80',65),tag('5741',65))
     const tracks=tag('1654ae6b',tag('ae',tag('d7',1),tag('73c5',1),tag('83',1),tag('86',str('V_VP8')),tag('e0',tag('b0',32),tag('ba',32))))
     const cluster=tag('1f43b675',tag('e7',0),tag('a3',129,0,0,128,frame))
     const src=URL.createObjectURL(new Blob([Uint8Array.from([...header,...tag('18538067',info,tracks,cluster)])],{type:'video/webm'}))
     for(const id of ['one','two']){
       const e=document.createElement('div'),v=document.createElement('video')
       Object.assign(e.dataset,{generationId:id,generationStatus:'generating',source:'generated',resultId:'same'})
       v.src=src
       await new Promise((ok,no)=>{v.onloadedmetadata=ok;v.onerror=()=>no(Error('fixture media'))})
       if(Math.round(v.duration)!==8)throw Error('duration')
       e.append(v);document.body.append(e);await Promise.resolve()
       e.dataset.generationStatus='completed';await Promise.resolve()
     }
   })()`)
 })
 await card.getByText(/观测 8 秒/).waitFor()
 console.log('PASS synthetic result transition and deduplication')
 await card.getByLabel('校正视频记录').click()
 await click('保存')
 await card.getByText(/约 \d+天后重置/).waitFor()
 await click('添加账号')
 await view('C')
 await button('关闭 成员C').last().click()
 await p.waitForFunction(()=>!busy)
 await view('MAIN')
 await electron.evaluate(({BrowserWindow})=>{
   const wc=BrowserWindow.getAllWindows().find(w=>w.isVisible()).contentView.children[0].webContents
   wc.focus()
   for(const type of ['keyDown','keyUp'])wc.sendInputEvent({type,keyCode:'T',modifiers:['control','shift']})
 })
 await button('关闭 成员C').waitFor()
 await view('C')
 await button('关闭 成员C').click()
 await waitAction()
 await click('协作中心')
 await p.waitForFunction(()=>!loading.size,null,{timeout:30000})
 await p.locator('[data-scope=attention]').click()
 assert.equal(await p.locator('article:visible').count(),1)
 await p.locator('[data-scope=all]').click()
 await p.locator('#filter').fill('成员C')
 assert.equal(await p.locator('article:visible').count(),1)
 await p.locator('#filter').fill('')
 await p.locator('#filter').blur()
 await p.screenshot({path:path.join(__dirname,'.cache','grid.png'),scale:'css'})
 await card.getByLabel('校正视频记录').click()
 await p.locator('dialog input').fill('2020-01-01T01:00')
 await click('保存')
 await card.getByText(/到期待核实/).first().waitFor()
 await electron.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(800,640))
 await p.waitForTimeout(350)
 assert(await p.evaluate(()=>document.querySelector('main').scrollWidth<=innerWidth))
 await p.locator('article').nth(1).getByText('打开',{exact:true}).click()
 await p.waitForFunction(()=>!busy)
 await view('B')
 await click('协作中心')
 await click('设置')
 await click('成员账号')
 await p.locator('.memberChips button').nth(2).click();await p.waitForFunction(()=>!busy)
 await click('从工作台移除')
 await click('确认移除')
 await click('返回协作中心')
 assert.equal(await p.getByRole('button',{name:'已移除'}).count(),0)
 await p.emulateMedia({colorScheme:'dark'})
 await p.screenshot({path:path.join(__dirname,'.cache','dark.png'),scale:'css'})
 await p.locator('article').first().getByText('打开',{exact:true}).click()
 await waitAction()
 await p.locator('#add').click()
 await waitAction()
 await p.locator('dialog input').nth(0).fill('离线密码测试')
 await p.locator('dialog input').nth(1).fill(login)
 await p.locator('dialog input').nth(2).fill(password)
 await click('登录')
 assert.equal(await p.locator('input[type=password]').count(),1)
 assert(await p.locator('input[type=password]').evaluate(e=>e.value.length===40))
 assert.equal(await p.locator('dialog input').first().inputValue(),login)
 assert(!fs.existsSync(path.join(home,'vault-v2.bin')))
 await p.screenshot({path:path.join(__dirname,'.cache','save-prompt.png'),scale:'css'})
 await click('保存并登录')
 await submitted()
 const blob=fs.readFileSync(path.join(home,'vault-v2.bin'))
 for(const secret of [login,password])assert(!blob.includes(secret))
 console.log('PASS prefill, opt-in, encryption and offline login')
 console.log('PASS 42px tabs, account grid, settings extraction, video, add/close/switch, narrow width')
 }finally{await electron.close()}
}
;(async()=>{await round(false);await round(true)})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{
 if(path.dirname(home)===__dirname&&path.basename(home).startsWith('tmp-ui-'))fs.rmSync(home,{recursive:true,maxRetries:4})
})
