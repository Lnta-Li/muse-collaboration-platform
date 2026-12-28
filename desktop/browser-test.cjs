'use strict'
const {_electron}=require('playwright')
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict')
const home=fs.mkdtempSync(path.join(__dirname,'tmp-browser-'))
fs.writeFileSync(path.join(home,'.isolated-test'),'')
const out=path.join(home,'output')
fs.mkdirSync(out)
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
async function check(){
 const electron=await _electron.launch({executablePath:process.env.TEST_RELEASE||path.join(__dirname,'node_modules/electron/dist/electron.exe'),
   args:[...(process.env.TEST_RELEASE?[]:[path.join(__dirname,'workbench.cjs')]),'--ui-test'],env:{...process.env,LAB_HOME:home},timeout:30000})
 try{
  const watchdog=setTimeout(()=>electron.process().kill(),50000)
  watchdog.unref()
  electron.on('close',()=>clearTimeout(watchdog))
  let p
    for(let i=0;i<80&&!p;i++){p=electron.windows().find(w=>w.url().endsWith('/workspace.html'));if(!p)await sleep(100)}
    assert(p,'workspace window')
  p.setDefaultTimeout(8500)
  await p.locator('nav .chosen').waitFor()
  const click=async label=>{await p.getByRole('button',{name:label,exact:true}).click();await p.waitForFunction(()=>!busy)}
  const errors=[]
  p.on('pageerror',e=>errors.push(e.name))
  await electron.evaluate(async({session,dialog,Notification},folder)=>{
    const profile=session.fromPartition('persist:workspace-main')
    profile.protocol.handle('https',req=>new Response('<p>test article</p><p>test article</p>',{headers:{'content-type':'text/html'}}))
    dialog.showMessageBoxSync=()=>1
    dialog.showErrorBox=()=>{globalThis.testError=true}
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[folder]})
    globalThis.saveCalls=0
    dialog.showSaveDialogSync=()=>{globalThis.saveCalls++;return undefined}
    if(process.env.TEST_TOAST==='1'){
      globalThis.toastResult='pending'
      const toast=new Notification({title:'协作工作台 · 离线自检',body:'正在验证系统通知，无需操作。',silent:true})
      toast.once('show',()=>{globalThis.toastResult='shown';setTimeout(()=>toast.close(),2000)})
      toast.once('failed',()=>{globalThis.toastResult='failed'})
      toast.show()
    }
    Notification.isSupported=()=>true
    Notification.prototype.show=function(){globalThis.testAlert=this}
    const close=Notification.prototype.close
    Notification.prototype.close=function(){if(this!==globalThis.testAlert)close.call(this)}
  },out)
  await click('协作中心')
  const context=async locator=>{
    const t0=Date.now()
    await locator.click({button:'right'})
    let menu
    for(let i=0;i<50&&!menu;i++){
      menu=electron.windows().find(page=>page.url().endsWith('/menu.html'))
      if(menu&&await menu.locator('button').count())break
      menu=undefined;await p.waitForTimeout(20)
    }
    assert(menu,'menu window shown')
    await menu.locator('button').first().waitFor({timeout:4000})
    console.log('menu popup ms',Date.now()-t0)
    assert.equal(await menu.locator('button:not(:has(svg path))').count(),0)
    return async action=>{
      await action(menu)
      for(let i=0;i<50;i++){
        const visible=await electron.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().some(w=>w.webContents.getURL().endsWith('menu.html')&&w.isVisible()))
        if(!visible)break
        if(i===49)throw Error('menu did not hide')
        await p.waitForTimeout(20)
      }
    }
  }
  const memberMenu=await context(p.locator('article').first())
  await memberMenu(async menu=>{
    await menu.keyboard.press('ArrowDown')
    assert.equal(await menu.locator(':focus').innerText(),'打开账号页')
    await menu.keyboard.press('Escape')
  })
  const editField=p.locator('#filter')
  await editField.fill('sample')
  const editMenu=await context(editField)
  await editMenu(menu=>menu.getByRole('menuitem',{name:/全选/}).click())
  await p.waitForFunction(()=>document.querySelector('#filter').selectionEnd-document.querySelector('#filter').selectionStart===6)
  await editField.fill('')
  console.log('PASS member menu icons, arrows, Escape, edit menu selection')
  await click('设置')
  await click('下载与保存位置')
  assert(await p.locator('#askSave').isChecked())
  await click('更改文件夹')
  assert(!await p.locator('#askSave').isChecked())
  await click('关闭')
  await p.locator('article').first().click({button:'right'})
  let memberMenu0
  for(let i=0;i<60;i++){
    memberMenu0=electron.windows().find(w=>w.url().endsWith('/menu.html'))
    if(memberMenu0&&await memberMenu0.locator('button').count())break
    memberMenu0=undefined;await sleep(100)
  }
  assert(memberMenu0,'member menu')
  await memberMenu0.getByRole('menuitem',{name:/以成员身份新建网页/}).click()
  let b
  for(let i=0;i<80&&!b;i++){
    b=electron.windows().find(page=>page.url().endsWith('/browser.html'))
    if(!b)await p.waitForTimeout(100)
  }
  assert(b,'browser shell loaded')
  b.setDefaultTimeout(8000)
  await b.locator('#homeInput').fill('offline.invalid')
  const browserMenu=await context(b.locator('#homeInput'))
  await browserMenu(menu=>menu.keyboard.press('Escape'))
  await b.locator('#homeInput').press('Enter')
  await b.waitForFunction(()=>document.getElementById('home').hidden&&!document.querySelector('#progress.on'))
  const inspect=()=>electron.evaluate(({BrowserWindow,session})=>{
    const host=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('browser.html'))
    const v=host.contentView.children[0]
    return {offset:v.getBounds().y,same:v.webContents.session===session.fromPartition('persist:workspace-main'),visible:v.getVisible(),url:v.webContents.getURL()}
  })
  const view=await inspect()
  assert(view.same&&view.visible&&view.url.includes('offline.invalid'))
  await b.locator('#menuBtn').click()
  let zoomMenu
  for(let i=0;i<60;i++){
    zoomMenu=electron.windows().find(w=>w.url().endsWith('/menu.html'))
    if(zoomMenu&&await zoomMenu.locator('button').count()>3)break
    zoomMenu=undefined;await sleep(100)
  }
  assert(zoomMenu,'browser menu')
  await zoomMenu.getByRole('menuitem',{name:/放大/}).click()
  await b.getByText('110%',{exact:true}).waitFor()
  await b.locator('#zoom').click()
  await b.keyboard.press('Control+f')
  await b.locator('#findText').fill('article')
  await b.waitForFunction(()=>document.querySelector('#findCount').textContent.includes('/2'))
  assert.equal((await inspect()).offset,126)
  await b.locator('#findClose').click()
  await b.locator('#address').fill('offline')
  await b.locator('#address').press('Enter')
  await b.waitForFunction(()=>document.querySelector('#address').value.includes('baidu.com'))
  const settled=async target=>{
    for(let i=0;i<100;i++){
      const done=await electron.evaluate(({BrowserWindow},target)=>{
        const wc=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('browser.html')).contentView.children[0].webContents
        return !wc.isLoading()&&wc.getURL().includes(target)
      },target)
      if(done)return
      await p.waitForTimeout(80)
    }
    throw Error('navigation did not settle: '+target)
  }
  await settled('baidu.com')
  await b.locator('#back').click()
  await settled('offline.invalid')
  await b.waitForFunction(()=>document.querySelector('#address').value.includes('offline.invalid'))
  console.log('PASS offline browser identity, home, navigation, find bounds, search and zoom')
  const download=()=>electron.evaluate(async({BrowserWindow})=>{
    const v=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('browser.html')).contentView.children[0]
    await v.webContents.executeJavaScript(`(()=>{const a=document.createElement('a');a.download='sample.txt';a.href=URL.createObjectURL(new Blob(['offline'],{type:'text/plain'}));document.body.append(a);a.click();a.remove()})()`)
  })
  await download()
  await download()
  for(let i=0;i<80;i++){
    const files=await p.evaluate(async()=> (await desk.command({op:'downloads'})).items)
    if(files.length===2&&files.every(x=>x.state==='completed'))break
    if(i===79)throw Error('two downloads did not finish')
    await p.waitForTimeout(100)
  }
  for(const name of ['sample.txt','sample (1).txt'])assert.equal(fs.readFileSync(path.join(out,name),'utf8'),'offline')
  await b.locator('#files').click()
  let panel
  for(let i=0;i<50&&!panel;i++){
    panel=electron.windows().find(page=>page.url().endsWith('/panel.html'))
    if(panel&&await panel.locator('.row').count()===2)break
    panel=undefined;await p.waitForTimeout(100)
  }
  assert(panel,'downloads panel shows two records')
  await panel.keyboard.press('Escape')
  await p.locator('#downloads').click()
  await p.locator('#askSave').check()
  await p.waitForFunction(()=>!document.querySelector('#askSave').disabled)
  assert(await p.evaluate(async()=> (await desk.command({op:'downloads'})).ask))
  assert.equal(await p.locator('.fileItem').count(),2)
  await download()
  for(let i=0;i<40&&!await electron.evaluate(()=>globalThis.saveCalls);i++)await p.waitForTimeout(100)
  assert.equal(await electron.evaluate(()=>globalThis.saveCalls),1)
  assert.equal(fs.readdirSync(out).length,2)
  await p.screenshot({path:path.join(__dirname,'.cache','downloads.png'),scale:'css'})
  await click('清除记录')
  assert.equal(fs.readdirSync(out).length,2)
  await click('关闭')
  console.log('PASS actual offline Blob downloads, duplicate names, ask once, cancel and clear')
  await electron.evaluate(({BrowserWindow})=>{
    const b=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('browser.html'))
    b.contentView.children[0].webContents.loadURL('https://offline.invalid/closing').catch(()=>{})
    b.close()
  })
  await p.locator('article').nth(1).getByText('打开',{exact:true}).click()
  await p.waitForFunction(()=>!busy)
  await p.locator('nav .tab').first().locator('button').first().click()
  await p.waitForFunction(()=>!busy)
  const signal=async text=>electron.evaluate(async({webContents},t)=>{
    const wc=webContents.getAllWebContents().find(w=>w.getURL().includes('workspace%20B')||decodeURIComponent(w.getURL()).includes('workspace B'))
    await wc.executeJavaScript("(()=>{const n=document.createElement('div');n.setAttribute('role','status');n.textContent="+JSON.stringify(t)+";document.body.append(n)})()")
  },text)
  await electron.evaluate(async({webContents,BrowserWindow})=>{
    const wc=webContents.getAllWebContents().find(w=>decodeURIComponent(w.getURL()).includes('workspace B'))
    BrowserWindow.getAllWindows()[0].minimize()
    await wc.executeJavaScript("document.title='(2) Offline'")
  })
  for(let i=0;i<20&&!await electron.evaluate(()=>!!globalThis.testAlert);i++)await p.waitForTimeout(100)
  assert(await electron.evaluate(()=>!!globalThis.testAlert))
  await electron.evaluate(()=>{globalThis.testAlert.emit('click')})
  await p.waitForFunction(()=>document.querySelector('nav .chosen span')?.textContent==='成员B')
  assert(!await electron.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].isMinimized()))
  console.log('PASS simulated native notification click restores minimized window and correct member')
  await signal('密码修改失败')
  await p.waitForTimeout(250)
  assert(!await p.locator('dialog').isVisible())
  await signal('密码修改成功')
  await p.getByText('将新密码保存到密码箱？').waitFor()
  assert.equal(await p.locator('dialog input[type=password]').inputValue(),'')
  await p.screenshot({path:path.join(__dirname,'.cache','new-password.png'),scale:'css'})
  await click('暂不保存')
  assert(!fs.existsSync(path.join(home,'vault-v2.bin')))
  await p.locator('nav .chosen').waitFor()
  await p.locator('nav .tab').first().locator('button').first().click()
  await p.waitForFunction(()=>!busy)
  await electron.evaluate(async({webContents})=>{
    const wc=webContents.getAllWebContents().find(w=>decodeURIComponent(w.getURL()).includes('workspace MAIN'))
    await wc.executeJavaScript("const banner=document.createElement('h2');banner.innerText='Password has been changed';document.body.append(banner)")
  })
  await p.getByText('将新密码保存到密码箱？').waitFor()
  await p.locator('dialog input').first().fill('sample@example.invalid')
  await p.locator('dialog input').last().fill(require('node:crypto').randomUUID())
  await click('保存')
  assert(await p.evaluate(async()=>{const state=await desk.command({op:'vault'});return state.saved.length===1&&state.saved[0]===mainId()}))
  console.log('PASS confirmed password saved to correct partition')
  console.log('PASS success-only password prompt, dismissal does not write a vault')
  if(process.env.TEST_TOAST==='1')console.log('Windows toast event:',await electron.evaluate(()=>globalThis.toastResult))
  assert.equal(errors.length,0)
 }finally{await electron.close()}
}
check().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{
 if(path.dirname(home)===__dirname&&path.basename(home).startsWith('tmp-browser-'))fs.rmSync(home,{recursive:true,maxRetries:5})
})
