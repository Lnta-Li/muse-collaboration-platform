'use strict'
// 内建浏览器大改 + 内置中继 全链路隔离测试(不碰真实账号数据)。
// 用法: node browser-tabs-test.cjs   环境变量 SHOT_DIR=截图目录
const {_electron}=require('playwright')
const path=require('node:path'),fs=require('node:fs'),http=require('node:http'),assert=require('node:assert/strict')
const {spawn}=require('node:child_process')
const home=fs.mkdtempSync(path.join(__dirname,'tmp-tabs-'))
fs.writeFileSync(path.join(home,'.isolated-test'),'')
const out=path.join(home,'output');fs.mkdirSync(out)
const shotDir=process.env.SHOT_DIR||out;fs.mkdirSync(shotDir,{recursive:true})
fs.writeFileSync(path.join(home,'downloads.json'),JSON.stringify({folder:out,ask:false}))
const page=(title,body)=>`<!doctype html><meta charset=utf-8><title>${title}</title><link rel=icon href="/favicon.ico"><body style="font-family:sans-serif;padding:40px"><h1>${title}</h1>${body||''}</body>`
const png1x1=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=','base64')
const server=http.createServer((req,res)=>{
  const u=new URL(req.url,'http://x')
  if(u.pathname==='/favicon.ico'){res.setHeader('content-type','image/png');return res.end(png1x1)}
  if(u.pathname==='/dl'){
    res.setHeader('content-type','text/plain')
    res.setHeader('content-disposition','attachment; filename="hello.txt"')
    return res.end('download-ok')
  }
  res.setHeader('content-type','text/html;charset=utf-8')
  if(u.pathname==='/a')return res.end(page('Page A','<p>alpha</p>'))
  if(u.pathname==='/b')return res.end(page('Page B','<p>beta</p>'))
  if(u.pathname==='/set')return res.end(page('Set',`<script>document.cookie='who=${u.searchParams.get('v')};path=/';localStorage.setItem('who','${u.searchParams.get('v')}');document.body.innerHTML+='<p id=out>set-${u.searchParams.get('v')}</p>'</script>`))
  if(u.pathname==='/read')return res.end(page('Read',`<p id=out></p><script>document.getElementById('out').textContent=document.cookie+'|'+(localStorage.getItem('who')||'')</script>`))
  if(u.pathname==='/login')return res.end(page('Login',`<form id=f><p><input id=u placeholder="电子邮箱或用户名" style="width:320px;height:36px"></p><p><input id=p type=password placeholder="密码" style="width:320px;height:36px"></p><button id=go>登录</button></form><script>f.onsubmit=e=>e.preventDefault()</script>`))
  return res.end(page('Home','<p>home</p>'))
})
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
async function main(){
  await new Promise(r=>server.listen(0,'127.0.0.1',r))
  const base='http://127.0.0.1:'+server.address().port
  // 测试中继(模拟新用户自部署)
  const relay=spawn(process.execPath,[path.join(__dirname,'..','relay','server.cjs')],{
    env:{...process.env,RELAY_HOST:'127.0.0.1',RELAY_PORT:'0',RELAY_DEVICE_TOKEN:'dev-test-token',RELAY_CONTROLLER_TOKEN:'ctl-test-token'},
    stdio:['ignore','pipe','pipe']})
  const relayPort=await new Promise((resolve,reject)=>{
    let buf=''
    relay.stdout.on('data',d=>{buf+=d;const m=buf.match(/127\.0\.0\.1:(\d+)/);if(m)resolve(Number(m[1]))})
    relay.on('exit',()=>reject(Error('relay exited: '+buf)))
    setTimeout(()=>reject(Error('relay start timeout')),8000)
  })
  const relayUrl='http://127.0.0.1:'+relayPort
  const electron=await _electron.launch({
    executablePath:process.env.TEST_RELEASE||path.join(__dirname,'node_modules/electron/dist/electron.exe'),
    args:[...(process.env.TEST_RELEASE?[]:[path.join(__dirname,'workbench.cjs')]),'--ui-test'],
    env:{...process.env,LAB_HOME:home,LAB_DIALOG_RESPONSE:'0'},timeout:30000})
  const pass=name=>console.log('PASS '+name)
  try{
    let p
    for(let i=0;i<80&&!p;i++){p=electron.windows().find(w=>w.url().endsWith('/workspace.html'));if(!p)await sleep(100)}
    assert(p,'workspace window')
    p.setDefaultTimeout(10000)
    await p.locator('nav .chosen').waitFor()
    const automation=async command=>{
      const info=JSON.parse(fs.readFileSync(path.join(home,'automation.json'),'utf8'))
      const res=await fetch('http://127.0.0.1:'+info.port+'/command',{method:'POST',
        headers:{'content-type':'application/json','x-automation-token':info.token},body:JSON.stringify(command)})
      return res.json()
    }
    const browserPages=()=>electron.windows().filter(w=>w.url().endsWith('/browser.html'))
    const waitBrowser=async n=>{
      for(let i=0;i<80;i++){if(browserPages().length>=n)return browserPages();await sleep(100)}
      throw Error('browser window not found')
    }
    const waitPanel=async()=>{
      for(let i=0;i<80;i++){
        const panel=electron.windows().find(w=>w.url().endsWith('/panel.html'))
        if(panel)return panel
        await sleep(100)
      }
      throw Error('panel not found')
    }
    const viewState=()=>electron.evaluate(({BrowserWindow})=>{
      const wins=BrowserWindow.getAllWindows().filter(w=>w.webContents.getURL().endsWith('browser.html'))
      return wins.map(w=>({bounds:w.getBounds(),maximized:w.isMaximized(),
        tabs:w.contentView.children.map(v=>({url:v.webContents.getURL(),visible:v.getVisible()}))}))
    })
    // 打开成员A内建浏览器
    await p.getByRole('button',{name:'协作中心',exact:true}).click()
    await p.waitForFunction(()=>!busy)
    await p.locator('article').first().click({button:'right'})
    let memberMenu
    for(let i=0;i<60;i++){
      memberMenu=electron.windows().find(w=>w.url().endsWith('/menu.html'))
      if(memberMenu&&await memberMenu.locator('button').count())break
      memberMenu=undefined;await sleep(100)
    }
    assert(memberMenu,'member context menu')
    await memberMenu.getByRole('menuitem',{name:/以成员身份新建网页/}).click()
    let [b]=await waitBrowser(1)
    b.setDefaultTimeout(10000)
    await b.locator('.tab').first().waitFor()
    assert.equal(await b.locator('.tab').count(),1)
    assert.match(await b.locator('.tab .who').first().innerText(),/成员/)
    await b.screenshot({path:path.join(shotDir,'01-标签栏与主页.png')})
    pass('browser window with identity tab')
    // 地址栏网址跳转
    await b.locator('#address').fill(base+'/a')
    await b.locator('#address').press('Enter')
    await b.waitForFunction(()=>document.querySelector('.tab .title')?.textContent==='Page A')
    assert.equal((await viewState())[0].tabs[0].visible,true)
    pass('address url navigation + tab title')
    // 新建标签(同窗)+切换+关闭
    await b.locator('#newTab').click()
    await b.waitForFunction(()=>document.querySelectorAll('.tab').length===2)
    await b.locator('#address').fill(base+'/b')
    await b.locator('#address').press('Enter')
    await b.waitForFunction(()=>document.querySelector('.tab.active .title')?.textContent==='Page B')
    await b.locator('.tab').first().click()
    await b.waitForFunction(()=>document.querySelector('.tab.active .title')?.textContent==='Page A')
    assert.match(await b.locator('#address').inputValue(),/\/a$/)
    await b.locator('.tab').nth(1).locator('.close').click()
    await b.waitForFunction(()=>document.querySelectorAll('.tab').length===1)
    pass('multi-tab new/switch/close in same window')
    // 关键词搜索(合并地址栏 -> 百度)
    await b.locator('#address').fill('hello world test')
    await b.locator('#address').press('Enter')
    await b.waitForFunction(()=>document.querySelector('#address').value.includes('baidu.com'))
    await b.locator('#back').click()
    await b.waitForFunction(()=>document.querySelector('#address').value.endsWith('/a'))
    pass('address keyword search + back')
    // 收藏 + 历史面板
    await b.locator('#star').click()
    await b.waitForFunction(()=>document.querySelector('#star').classList.contains('faved'))
    await b.locator('#favoritesBtn').click()
    let panel=await waitPanel()
    await panel.locator('.row').first().waitFor()
    assert.match(await panel.locator('#list').innerText(),/Page A/)
    await panel.screenshot({path:path.join(shotDir,'02-收藏面板.png')})
    await panel.keyboard.press('Escape')
    await sleep(300)
    await b.locator('#historyBtn').click()
    panel=await waitPanel()
    await panel.waitForFunction(()=>document.querySelector('#title').textContent.includes('历史'))
    assert.match(await panel.locator('#list').innerText(),/Page A/)
    await panel.screenshot({path:path.join(shotDir,'03-历史面板.png')})
    await panel.keyboard.press('Escape')
    await sleep(300)
    pass('favorite toggle + favorites/history panels')
    // 下载真实文件 + 下载面板
    await b.locator('#address').fill(base+'/dl')
    await b.locator('#address').press('Enter')
    for(let i=0;i<60&&!fs.existsSync(path.join(out,'hello.txt'));i++)await sleep(150)
    assert.equal(fs.readFileSync(path.join(out,'hello.txt'),'utf8'),'download-ok')
    await b.locator('#files').click()
    panel=await waitPanel()
    await panel.waitForFunction(()=>document.querySelector('#list').textContent.includes('hello.txt'))
    assert.match(await panel.locator('#list').innerText(),/已完成/)
    await panel.screenshot({path:path.join(shotDir,'04-下载面板.png')})
    await panel.keyboard.press('Escape')
    await sleep(300)
    pass('real download + downloads panel completed state')
    // 所有权隔离:自动化开成员B进独立 AI 窗口,不进用户窗口
    const opened=await automation({member:'B',action:'open',url:base+'/set?v=B'})
    assert.equal(opened.ok,true,JSON.stringify(opened))
    assert.ok(opened.tabId)
    await sleep(500)
    assert.equal(await b.locator('.tab').count(),1,'AI tab must not enter user window')
    const tabsB=await automation({member:'B',action:'tabs'})
    assert.equal(tabsB.tabs.length,1)
    assert.equal(tabsB.tabs[0].tabId,opened.tabId)
    const gotoA=await automation({member:'MAIN',action:'goto',url:base+'/set?v=A'})
    assert.equal(gotoA.ok,true)
    const readB=await automation({member:'B',tabId:opened.tabId,action:'goto',url:base+'/read'})
    assert.equal(readB.ok,true)
    let st=await automation({member:'B',tabId:opened.tabId,action:'state'})
    assert.match(st.text,/who=B\|B/)
    const readA=await automation({member:'MAIN',url:base+'/set?v=A',action:'goto'})
    st=await automation({member:'MAIN',action:'goto',url:base+'/read'})
    st=await automation({member:'MAIN',action:'state'})
    assert.match(st.text,/who=A\|A/)
    pass('AI/user window ownership isolated cookie/localStorage')
    // 自动化安全规则不回退
    const pub=await automation({member:'MAIN',action:'publish'})
    assert.equal(pub.blocked,true)
    const up=await automation({member:'MAIN',action:'upload',files:[path.join(out,'hello.txt')]})
    assert.equal(up.ok,false)
    assert.match(up.error,/whitelist/)
    pass('automation publish blocked + whitelist enforced')
    // 标签右键菜单:分离为独立窗口(先在用户窗手动开第二个标签)
    await automation({member:'MAIN',action:'sessionEnd'});await sleep(500)
    await b.locator('#newTab').click()
    await b.waitForFunction(()=>document.querySelectorAll('.tab').length===2)
    await b.locator('.tab').nth(1).click({button:'right'})
    let menu
    for(let i=0;i<60;i++){
      menu=electron.windows().find(w=>w.url().endsWith('/menu.html'))
      if(menu&&await menu.locator('button').count())break
      menu=undefined;await sleep(100)
    }
    assert(menu,'tab context menu shown')
    const labels=await menu.locator('button').allInnerTexts()
    for(const want of ['分离为独立窗口','复制链接','关闭标签页','关闭其他标签页'])
      assert(labels.some(x=>x.includes(want)),'menu has '+want+': '+labels)
    await menu.getByRole('menuitem',{name:/分离为独立窗口/}).click()
    await waitBrowser(2)
    pass('tab context menu detach to new window')
    // 关掉分离窗口,回到单窗
    await electron.evaluate(({BrowserWindow})=>{
      const wins=BrowserWindow.getAllWindows().filter(w=>w.webContents.getURL().endsWith('browser.html'))
      wins[wins.length-1].close()
    })
    for(let i=0;i<50&&browserPages().length!==1;i++)await sleep(100)
    assert.equal(browserPages().length,1)
    b=browserPages()[0]
    // 密码填充回归(保存 -> 下拉 -> 填充)
    await automation({member:'MAIN',action:'goto',url:base+'/login'})
    await electron.evaluate(async({webContents})=>{
      const wc=webContents.getAllWebContents().find(w=>w.getURL().endsWith('/login'))
      await wc.executeJavaScript(`(()=>{document.getElementById('u').value='tester@example.invalid';document.getElementById('p').value='pw-test-123456';document.getElementById('go').click()})()`)
    })
    await sleep(900)
    await automation({member:'MAIN',action:'goto',url:base+'/login'})
    await sleep(500)
    const filled=await electron.evaluate(async({webContents})=>{
      const wc=webContents.getAllWebContents().find(w=>w.getURL().endsWith('/login'))
      const sleep2=ms=>new Promise(r=>setTimeout(r,ms))
      await wc.executeJavaScript(`document.getElementById('u').focus();document.getElementById('u').click()`)
      await sleep2(700)
      const hasBox=await wc.executeJavaScript(`!!document.querySelector('[data-lab-credential-box]')`)
      if(!hasBox)return {hasBox}
      await wc.executeJavaScript(`document.querySelector('[data-lab-credential-item]').click()`)
      await sleep2(500)
      return {hasBox,...await wc.executeJavaScript(`({u:document.getElementById('u').value,p:document.getElementById('p').value})`)}
    })
    assert.equal(filled.hasBox,true,'credential dropdown shown')
    assert.equal(filled.u,'tester@example.invalid')
    assert.equal(filled.p,'pw-test-123456')
    pass('password save + dropdown fill regression')
    // 窗口尺寸记忆:改尺寸 -> 关窗 -> 重开恢复
    await electron.evaluate(({BrowserWindow})=>{
      const w=BrowserWindow.getAllWindows().find(x=>x.webContents.getURL().endsWith('browser.html'))
      const b0=w.getBounds()
      w.setBounds({x:b0.x,y:b0.y,width:920,height:640})
    })
    await sleep(900)
    const before=(await viewState())[0].bounds
    assert.equal(before.width,920)
    await electron.evaluate(({BrowserWindow})=>{
      BrowserWindow.getAllWindows().find(x=>x.webContents.getURL().endsWith('browser.html')).close()
    })
    for(let i=0;i<50&&browserPages().length;i++)await sleep(100)
    await automation({member:'MAIN',action:'open'})
    ;[b]=await waitBrowser(1)
    await b.locator('.tab').first().waitFor()
    const after=(await viewState())[0].bounds
    assert.ok(Math.abs(after.width-920)<=2&&Math.abs(after.height-640)<=2,'bounds restored '+JSON.stringify(after))
    await b.screenshot({path:path.join(shotDir,'05-尺寸恢复后主页.png')})
    pass('window size memory across close/reopen')
    // 中继:未配置引导 -> 填配置 -> 连接 -> 凭据自动准备 -> 经通道操作
    await p.bringToFront()
    await p.locator('#settings').click();await sleep(600)
    await p.getByRole('button',{name:'浏览器操控'}).click();await sleep(800)
    await p.waitForFunction(()=>document.querySelector('#settingsPage')?.textContent.includes('未配置'))
    assert.match(await p.locator('#settingsPage').innerText(),/relay\/README\.md/)
    await p.screenshot({path:path.join(shotDir,'06-中继未配置引导.png')})
    await p.locator('label',{hasText:'服务器地址'}).locator('input').fill(relayUrl)
    await p.locator('label',{hasText:'服务器令牌'}).locator('input').fill('dev-test-token')
    await p.getByRole('button',{name:'保存并连接'}).click()
    try{
      await p.waitForFunction(()=>document.querySelector('#settingsPage')?.textContent.includes('已连接'),null,{timeout:12000})
    }catch(e){
      console.log('DEBUG settingsPage',(await p.locator('#settingsPage').innerText()).slice(0,400))
      console.log('DEBUG relayState',await p.evaluate(async()=>desk.command({op:'relayState'})))
      throw e
    }
    const relaySt=await p.evaluate(async()=>desk.command({op:'relayState'}))
    assert.equal(relaySt.installReady,true,'single credential auto-provisioned on save')
    await p.screenshot({path:path.join(shotDir,'07-中继已连接.png')})
    await p.getByRole('button',{name:'返回协作中心'}).click();await sleep(400)
    pass('relay unconfigured guide + configure + connected + auto-provision')
    // 安装口令里的单一凭据同步回写隔离 controller.json,测试从这里取(不进渲染进程)
    const ctlCfg=JSON.parse(fs.readFileSync(path.join(home,'controller.json'),'utf8'))
    assert.equal(ctlCfg.url,relayUrl)
    assert.match(ctlCfg.token,/^[0-9a-f]{64}$/)
    const relayCmd=async command=>{
      const res=await fetch(relayUrl+'/command',{method:'POST',
        headers:{'content-type':'application/json','x-relay-token':ctlCfg.token},
        body:JSON.stringify(command)})
      return res.json()
    }
    const viaRelay=await relayCmd({member:'MAIN',action:'open',url:base+'/a'})
    assert.equal(viaRelay.ok,true,JSON.stringify(viaRelay))
    assert.ok(viaRelay.tabId)
    const relayState=await relayCmd({member:'MAIN',tabId:viaRelay.tabId,action:'state'})
    assert.match(relayState.text,/alpha/)
    const relayPub=await relayCmd({member:'MAIN',action:'publish'})
    assert.equal(relayPub.blocked,true)
    const badToken=await fetch(relayUrl+'/command',{method:'POST',
      headers:{'content-type':'application/json','x-relay-token':'wrong'},body:'{}'})
    assert.equal(badToken.status,401)
    pass('relay channel operates browser tab + publish blocked + auth')
    console.log('RESULT ALL PASS')
  }finally{
    await electron.close().catch(()=>{})
    relay.kill()
    server.close()
  }
}
main().catch(e=>{console.error('FAIL',e);process.exitCode=1}).finally(()=>{
  if(!process.env.KEEP_HOME&&path.dirname(home)===__dirname&&path.basename(home).startsWith('tmp-tabs-'))
    fs.rmSync(home,{recursive:true,maxRetries:5})
})
