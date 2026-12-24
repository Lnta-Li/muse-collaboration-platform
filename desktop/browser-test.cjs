const {_electron}=require('./.cache/pw/node_modules/playwright')
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict')
const home=fs.mkdtempSync(path.join(__dirname,'tmp-browser-'))
fs.writeFileSync(path.join(home,'.isolated-test'),'')
;(async()=>{
 const electron=await _electron.launch({executablePath:path.join(__dirname,'node_modules/electron/dist/electron.exe'),
  args:[path.join(__dirname,'workbench.cjs'),'--ui-test'],env:{...process.env,LAB_HOME:home},timeout:30000})
 try{
  const p=await electron.firstWindow();p.setDefaultTimeout(10000)
  await p.locator('nav .chosen').waitFor()
  // 成员 partition 预置 cookie,验证内部浏览器同 partition 可见
  await electron.evaluate(async({session})=>{
    const s=session.fromPartition('persist:workspace-main')
    await s.cookies.set({url:'https://example.invalid/',name:'marker',value:'memberA',expirationDate:Date.now()/1000+3600})
    await s.cookies.flushStore()
  })
  // 通过 IPC 等价路径打开内部浏览器(右键菜单为原生菜单,Playwright 无法点;菜单项代码与 op browser 共用 openBrowser)
  const before=await electron.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().length)
  const mid=await p.evaluate(async()=>{const m=await desk.command({op:'accounts'});await desk.command({op:'browser',id:m.members[0].id});return m.members[0].id});console.log('MEMBER',mid)
  await p.waitForTimeout(1500)
  const wins=await electron.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().map(w=>({title:w.getTitle(),url:w.webContents.getURL(),children:w.contentView.children.length})))
  console.log('WINDOWS',JSON.stringify(wins))
  assert(wins.length===before+1,'browser window opened')
  const bw=wins.find(w=>w.url.includes('browser.html'))
  assert(bw&&bw.children>=1,'browser shell + page view')
  // 在内部浏览器里导航 example.com 并查 cookie partition
  const result=await electron.evaluate(async({BrowserWindow,session})=>{
    const w=BrowserWindow.getAllWindows().find(x=>x.webContents.getURL().includes('browser.html'))
    const view=w.contentView.children[0]
    const sameSession=view.webContents.session===session.fromPartition('persist:workspace-main')
    view.webContents.loadURL('https://example.com/').catch(()=>{});await new Promise(r=>setTimeout(r,4000))
    return {sameSession,url:view.webContents.getURL(),title:view.webContents.getTitle(),
      cookie:(await session.fromPartition('persist:workspace-main').cookies.get({url:'https://example.invalid/',name:'marker'}))[0]?.value}
  })
  console.log('NAV',JSON.stringify(result))
  assert(result.sameSession&&result.cookie==='memberA','login state inherited via same partition')
  assert(result.url.includes('example.com'),'address navigation works: '+result.url)
  // 百度搜索 URL 解析(不真连百度也可验 resolve 逻辑经 go)
  const searchUrl=await electron.evaluate(async({BrowserWindow})=>{
    const w=BrowserWindow.getAllWindows().find(x=>x.webContents.getURL().includes('browser.html'))
    await w.webContents.executeJavaScript("document.querySelector('#search').value='测试搜索';document.querySelector('#searchForm').requestSubmit()")
    await new Promise(r=>setTimeout(r,2500))
    return w.contentView.children[0].webContents.getURL()
  })
  console.log('SEARCH',searchUrl)
  assert(searchUrl.includes('baidu.com'),'baidu search')
  // 成员页外链 window.open 不跳系统:在成员 view 里 window.open 外站,应新开内部窗口
  const countBefore=await electron.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().length)
  await electron.evaluate(async({BrowserWindow})=>{
    const main=BrowserWindow.getAllWindows().find(x=>x.webContents.getURL().includes('workspace.html'))
    const view=main.contentView.children[0]
    await view.webContents.executeJavaScript("window.open('https://example.org/')")
    await new Promise(r=>setTimeout(r,2000))
  })
  const countAfter=await electron.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().length)
  console.log('EXTERNAL window.open windows',countBefore,'->',countAfter)
  assert(countAfter===countBefore+1,'external link opens internal browser, not system')
  // 关窗回归:关闭所有内部浏览器窗口不得报 Object has been destroyed
 const mainErrors=[]
 electron.process().stderr.on('data',d=>mainErrors.push(String(d)))
 electron.process().stdout.on('data',d=>mainErrors.push(String(d)))
 await electron.evaluate(async({BrowserWindow})=>{
   for(const w of BrowserWindow.getAllWindows().filter(x=>x.webContents.getURL().includes('browser.html')))w.close()
   await new Promise(r=>setTimeout(r,1500))
 })
 const afterClose=await electron.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().length)
 console.log('CLOSE windows',countAfter,'->',afterClose)
 assert(afterClose===before,'browser windows closed cleanly')
 // 加载中立刻关窗
 await p.evaluate(async()=>{const m=await desk.command({op:'accounts'});await desk.command({op:'browser',id:m.members[0].id})})
 await p.waitForTimeout(300)
 await electron.evaluate(async({BrowserWindow})=>{
   const w=BrowserWindow.getAllWindows().find(x=>x.webContents.getURL().includes('browser.html'))
   if(w){w.contentView.children[0].webContents.loadURL('https://example.com/').catch(()=>{});w.close()}
   await new Promise(r=>setTimeout(r,1500))
 })
 const afterFastClose=await electron.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().length)
 console.log('FAST CLOSE windows ->',afterFastClose)
 assert(afterFastClose===before,'close during load clean')
 assert(!mainErrors.join('').includes('Object has been destroyed'),'no destroyed-object error: '+mainErrors.join(''))
 // 主窗口仍可用
 await p.locator('nav .chosen').waitFor()
 console.log('PASS browser window, navigation, baidu search, partition inheritance, external internal, close regression')
 }finally{await electron.close().catch(()=>{});fs.rmSync(home,{recursive:true,force:true})}
})().catch(e=>{console.error(e);process.exit(1)})
