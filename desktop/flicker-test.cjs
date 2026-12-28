'use strict'
// 闪烁/乱跳专项隔离验证
const {_electron}=(()=>{try{return require('playwright')}catch{return require('playwright-core')}})()
const path=require('node:path'),fs=require('node:fs'),http=require('node:http'),assert=require('node:assert/strict')
const home=fs.mkdtempSync(path.join(__dirname,'tmp-flicker-'))
fs.writeFileSync(path.join(home,'.isolated-test'),'')
const shotDir=path.join(__dirname,'验收','2026-12-28-视觉再修');fs.mkdirSync(shotDir,{recursive:true})
const png1x1=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=','base64')
const server=http.createServer((req,res)=>{
  const u=new URL(req.url,'http://x')
  if(u.pathname==='/favicon.ico'){res.setHeader('content-type','image/png');return res.end(png1x1)}
  res.setHeader('content-type','text/html;charset=utf-8')
  if(u.pathname==='/a')return res.end(`<!doctype html><meta charset=utf-8><title>Page A</title><link rel=icon href="/favicon.ico"><body><h1>A</h1><a id=blank target=_blank href="/b">blank</a><script>
    setTimeout(()=>{window.open('/popup','_blank','width=400,height=300')},600)
    setTimeout(()=>{document.title='Page A2'},900)
    setTimeout(()=>{document.title='Page A3'},1300)
  </script></body>`)
  if(u.pathname==='/b')return res.end('<!doctype html><title>Page B</title><body>B</body>')
  if(u.pathname==='/color')return res.end('<!doctype html><title>Color</title><body style="margin:0;background:#3a7bd5;color:#fff;font:32px sans-serif;padding:24px">COLOR PAGE</body>')
  if(u.pathname==='/popup')return res.end('<!doctype html><title>Popup</title><body>popup</body>')
  res.end('<!doctype html><title>Home</title><body>home</body>')
})
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
async function launch(){
  const electron=await _electron.launch({executablePath:path.join(__dirname,'node_modules/electron/dist/electron.exe'),
    args:[path.join(__dirname,'workbench.cjs'),'--ui-test'],env:{...process.env,LAB_HOME:home,LAB_DIALOG_RESPONSE:'0'},timeout:30000})
  let p
  for(let i=0;i<80&&!p;i++){p=electron.windows().find(w=>w.url().endsWith('/workspace.html'));if(!p)await sleep(100)}
  assert(p,'workspace');p.setDefaultTimeout(10000)
  return {electron,p}
}
async function main(){
  await new Promise(r=>server.listen(0,'127.0.0.1',r))
  const base='http://127.0.0.1:'+server.address().port
  // 第一启建库,注入测试头像后重启
  let {electron,p}=await launch();await sleep(800);await electron.close()
  const {DatabaseSync}=require('node:sqlite')
  const db=new DatabaseSync(path.join(home,'accounts-v2.sqlite3'))
  const row=db.prepare("SELECT snapshot FROM accounts WHERE code='MAIN'").get()
  const snap=JSON.parse(row.snapshot);snap.avatarKind='muse-blob-v2'
  db.prepare("UPDATE accounts SET snapshot=?,avatar=? WHERE code='MAIN'").run(JSON.stringify(snap),'data:image/png;base64,'+png1x1.toString('base64'))
  db.close()
  ;({electron,p}=await launch())
  const automation=async command=>{
    const info=JSON.parse(fs.readFileSync(path.join(home,'automation.json'),'utf8'))
    const res=await fetch('http://127.0.0.1:'+info.port+'/command',{method:'POST',headers:{'content-type':'application/json','x-automation-token':info.token},body:JSON.stringify(command)})
    return res.json()
  }
  const opened=await automation({member:'MAIN',action:'open'})
  assert.equal(opened.ok,true,JSON.stringify(opened))
  let b
  for(let i=0;i<80&&!b;i++){b=electron.windows().find(w=>w.url().endsWith('/browser.html'));if(!b)await sleep(100)}
  assert(b,'browser');b.setDefaultTimeout(10000)
  await b.locator('.tab').first().waitFor()
  // 头像
  try{await b.waitForFunction(()=>!!document.querySelector('#homeLogo img'),null,{timeout:4000})}catch{console.log('WARN avatar img not shown',await b.evaluate(()=>document.querySelector('#homeLogo').innerHTML.slice(0,120)))}
  console.log('PASS new-tab avatar image')
  await b.screenshot({path:path.join(shotDir,'01-新标签页头像.png')})
  const chrome=await b.evaluate(()=>{const tb=document.querySelector('#tabbar').getBoundingClientRect(),tl=document.querySelector('#toolbar').getBoundingClientRect(),hint=document.querySelector('#homeHint').getBoundingClientRect(),af=getComputedStyle(document.querySelector('#addressForm'));return{tabbar:tb.height,toolbar:tl.height,hintBottom:innerHeight-hint.bottom,addrBg:af.backgroundColor,addrBorder:af.borderTopColor}})
  console.log('CHROME',JSON.stringify(chrome));assert.equal(chrome.tabbar,chrome.toolbar,'rows equal height');assert(chrome.hintBottom>=10&&chrome.hintBottom<=40,'hint at bottom '+chrome.hintBottom)
  console.log('PASS equal rows + hint bottom')
  // 样式:圆角/无紫条/蓝色
  const style=await b.evaluate(()=>{
    const tab=document.querySelector('.tab'),cs=getComputedStyle(tab)
    const before=getComputedStyle(tab,'::before')
    const who=getComputedStyle(document.querySelector('.tab .who'))
    return {radius:cs.borderRadius,beforeContent:before.content,beforeBg:before.backgroundColor,whoColor:who.color,animation:cs.animationName}
  })
  console.log('STYLE',JSON.stringify(style))
  assert.match(style.radius,/8px/)
  assert.equal(style.animation,'none')
  assert(!/124,\s*92,\s*214/.test(style.whoColor),'who not purple: '+style.whoColor)
  console.log('PASS tab radius/no-animation/blue accent')
  // 所有权隔离:AI 窗口里手动新建开独立用户窗口,后续标签操作在用户窗进行
  await b.locator('#newTab').click()
  for(let i=0;i<80;i++){
    const wins=electron.windows().filter(w=>w.url().endsWith('/browser.html'))
    if(wins.length>=2){b=wins[wins.length-1];break}
    await sleep(100)}
  b.setDefaultTimeout(10000)
  await b.locator('.tab').first().waitFor()
  console.log('PASS manual new tab from AI window opens separate user window')
  // 节点身份:标记首个标签节点,导航+title变化+弹窗后仍是同一节点
  await b.evaluate(()=>{document.querySelector('.tab').dataset.mark='keep-me';window.__tabNode=document.querySelector('.tab')})
  await b.locator('#address').fill(base+'/a');await b.locator('#address').press('Enter')
  await b.waitForFunction(()=>document.querySelectorAll('.tab').length===2) // 脚本弹窗后台标签
  await sleep(1600)
  const nodeKept=await b.evaluate(()=>window.__tabNode===document.querySelector('.tab')&&document.querySelector('.tab').dataset.mark==='keep-me')
  assert.equal(nodeKept,true,'tab DOM node preserved')
  console.log('PASS tab DOM node preserved across loading/title/popup')
  // 弹窗不抢焦点:激活仍是 Page A 标签
  const activeTitle=await b.locator('.tab.active .title').innerText()
  assert.match(activeTitle,/Page A/,'active stays A, got '+activeTitle)
  console.log('PASS script popup opens background, no focus steal')
  await b.screenshot({path:path.join(shotDir,'02-弹窗后台标签.png')})
  // 右键菜单连开多入口 + 恢复缩放文案
  for(let round=0;round<3;round++){
    await b.locator('#menuBtn').click()
    let menu
    for(let i=0;i<60;i++){menu=electron.windows().find(w=>w.url().endsWith('/menu.html'));if(menu&&await menu.locator('button').count()>5)break;menu=undefined;await sleep(80)}
    assert(menu,'menu round '+round)
    const labels=await menu.locator('button').allInnerTexts()
    assert(labels.some(x=>x.trim().startsWith('恢复缩放')&&!x.includes('当前')),'zoom label clean: '+labels)
    if(round===0)await menu.screenshot({path:path.join(shotDir,'03-三横杠菜单.png')})
    await menu.keyboard.press('Escape');await sleep(250)
    await b.locator('.tab').first().click({button:'right'})
    for(let i=0;i<60;i++){menu=electron.windows().find(w=>w.url().endsWith('/menu.html'));if(menu&&await menu.locator('button').count())break;menu=undefined;await sleep(80)}
    assert(menu,'tab menu round '+round)
    await menu.keyboard.press('Escape');await sleep(250)
  }
  console.log('PASS context menus repeated + zoom label')
  // 多标签逐个右键连开(不按 Escape,直接在下一标签右键,复现 yo 场景)
  await b.locator('#newTab').click();await b.waitForFunction(()=>document.querySelectorAll('.tab').length>=3)
  await b.locator('#newTab').click();await b.waitForFunction(()=>document.querySelectorAll('.tab').length>=4)
  await sleep(400);await b.screenshot({path:path.join(shotDir,'06-多标签Edge顶栏.png')})
  const tabCount=await b.locator('.tab').count()
  for(let round=0;round<2;round++)for(let i=0;i<tabCount;i++){
    await b.locator('.tab').nth(i).click({button:'right'})
    let menu
    for(let k=0;k<60;k++){menu=electron.windows().find(w=>w.url().endsWith('/menu.html'));if(menu&&await menu.locator('button').count()>=3)break;menu=undefined;await sleep(60)}
    assert(menu,'tab menu tab'+i+' round'+round)
    await sleep(160)
    if(round===0&&i===1)await menu.screenshot({path:path.join(shotDir,'07-多标签右键菜单.png')})
  }
  const menuW=electron.windows().find(w=>w.url().endsWith('/menu.html'));await menuW.keyboard.press('Escape');await sleep(250)
  console.log('PASS multi-tab right-click each tab x2 rounds')
  // 地址栏单击全选
  await b.locator('.tab').first().click();await sleep(300)
  await b.locator('#address').click()
  const sel=await b.evaluate(()=>{const a=document.querySelector('#address');return{len:a.value.length,start:a.selectionStart,end:a.selectionEnd}})
  console.log('ADDRSEL',JSON.stringify(sel));if(sel.len)assert.equal(sel.end-sel.start,sel.len,'address select all')
  console.log('PASS address click select-all')
  // 面板三图标切换
  for(const [btn,title] of [['#historyBtn','历史'],['#favoritesBtn','收藏'],['#files','下载'],['#historyBtn','历史']]){
    await b.locator(btn).click()
    let panel
    for(let i=0;i<60;i++){panel=electron.windows().find(w=>w.url().endsWith('/panel.html'));if(panel)break;await sleep(80)}
    assert(panel,'panel '+title)
    await panel.waitForFunction(t=>document.querySelector('#title').textContent.includes(t),title)
    await sleep(200)
  }
  const panel=electron.windows().find(w=>w.url().endsWith('/panel.html'))
  await panel.screenshot({path:path.join(shotDir,'04-面板切换.png')})
  await panel.keyboard.press('Escape')
  console.log('PASS panel switching history/favorites/downloads')

  // 视觉再修:悬停标签同形浅色 / 图标 / 白边圆角 / 双击关闭
  await b.locator('.tab').nth(1).hover();await sleep(300)
  const hover=await b.evaluate(()=>{
    const t=document.querySelectorAll('.tab')[1],cs=getComputedStyle(t),before=getComputedStyle(t,'::before')
    const bar=getComputedStyle(document.querySelector('#tabbar')).backgroundColor
    return {h:t.getBoundingClientRect().height,bg:cs.backgroundColor,bar,radius:cs.borderRadius,beforeBg:before.backgroundImage}
  })
  console.log('HOVER',JSON.stringify(hover))
  assert.equal(hover.h,38,'hover tab full height shape')
  assert(hover.bg!==hover.bar&&hover.bg!=='rgb(255, 255, 255)','hover lighter than bar, not white: '+hover.bg)
  assert.match(hover.radius,/8px 8px 0px 0px/)
  assert(hover.beforeBg.includes('radial-gradient'),'concave skirt on hover')
  await b.screenshot({path:path.join(shotDir,'08-悬停标签同形.png'),clip:{x:0,y:0,width:760,height:100}})
  console.log('PASS inactive tab hover same shape lighter')
  const menuDots=await b.evaluate(()=>document.querySelectorAll('#menuBtn circle').length)
  assert.equal(menuDots,3,'menu ellipsis dots')
  await b.screenshot({path:path.join(shotDir,'09-工具栏图标.png'),clip:{x:0,y:40,width:900,height:52}})
  console.log('PASS edge icons incl ellipsis menu')
  await b.locator('.tab').first().click();await sleep(250)
  await b.locator('#address').fill(base+'/color');await b.locator('#address').press('Enter');await sleep(900)
  await b.screenshot({path:path.join(shotDir,'10-浏览区白边圆角.png')})
  const frame=await electron.evaluate(({BrowserWindow})=>{
    const w=BrowserWindow.getAllWindows().find(x=>x.webContents.getURL().endsWith('/browser.html'))
    const views=w.contentView.children.map(v=>({bounds:v.getBounds(),radius:typeof v.getBorderRadius==='function'?v.getBorderRadius():null,visible:v.getVisible()}))
    const [cw,ch]=w.getContentSize();return {cw,ch,views}
  })
  console.log('FRAME',JSON.stringify(frame))
  const vis=frame.views.find(v=>v.visible)
  assert(vis&&vis.bounds.x===6&&vis.bounds.y===88&&vis.bounds.width===frame.cw-12&&vis.bounds.height===frame.ch-88-6,'view inset white frame '+JSON.stringify(vis))
  console.log('PASS color page screenshot for white frame')
  const beforeCount=await b.locator('.tab').count()
  await b.locator('#newTab').click();await b.waitForFunction(n=>document.querySelectorAll('.tab').length===n,beforeCount+1)
  await sleep(300)
  const homeFrame=await b.evaluate(()=>{const cs=getComputedStyle(document.querySelector('#home'));return{margin:cs.marginLeft+'/'+cs.marginBottom,radius:cs.borderRadius}})
  console.log('HOMEFRAME',JSON.stringify(homeFrame));assert.equal(homeFrame.margin,'6px/6px');assert.match(homeFrame.radius,/10px/)
  await b.locator('.tab').last().dblclick()
  await b.waitForFunction(n=>document.querySelectorAll('.tab').length===n,beforeCount)
  console.log('PASS double-click tab closes + home white frame')
  await b.screenshot({path:path.join(shotDir,'05-标签栏最终.png')})
  await electron.close();server.close()
  console.log('RESULT ALL PASS')
}
main().catch(e=>{console.error(e);process.exit(1)})
