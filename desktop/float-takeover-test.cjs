'use strict'
// V1.7.9 焦点隔离/胶囊分离/自绘窗口按钮/顶部居中悬浮按钮/锁定例外 隔离验证。不碰真实账号。
// 焦点验证只用 Electron 焦点状态断言 + 应用内合成输入并发断言,禁止 OS 级输入模拟。
const {_electron}=(()=>{try{return require('playwright')}catch{return require('playwright-core')}})()
const path=require('node:path'),fs=require('node:fs'),http=require('node:http'),assert=require('node:assert/strict')
const home=fs.mkdtempSync(path.join(__dirname,'tmp-float-'))
fs.writeFileSync(path.join(home,'.isolated-test'),'')
const page=`<!doctype html><meta charset=utf-8><title>FloatTest</title><body style="margin:0;background:#cfe3ff;font-family:sans-serif">
<button id=btn style="width:160px;height:50px;margin:60px">点我按钮</button><div id=out>0</div>
<input id=inp placeholder="AI输入框" style="width:260px;height:36px;margin:20px 60px">
<button id=pop style="width:160px;height:40px;margin:20px 60px">弹窗按钮</button>
<div style="height:900px;background:linear-gradient(#cfe3ff,#fff)"></div>
<script>let n=0;document.getElementById('btn').onclick=()=>document.getElementById('out').textContent=++n
document.getElementById('pop').onclick=()=>window.open(location.href+'?popup=1','_blank')</script></body>`
const server=http.createServer((req,res)=>{res.setHeader('content-type','text/html;charset=utf-8');res.end(page)})
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const shotDir=path.join(__dirname,'验收','2026-12-28-窗口层级标签隔离')
async function main(){
  await new Promise(r=>server.listen(0,'127.0.0.1',r))
  const base='http://127.0.0.1:'+server.address().port+'/'
  const electron=await _electron.launch({executablePath:path.join(__dirname,'node_modules/electron/dist/electron.exe'),
    args:[path.join(__dirname,'workbench.cjs'),'--ui-test'],
    env:{...process.env,LAB_HOME:home,LAB_DIALOG_RESPONSE:'0'},timeout:30000})
  const results=[]
  const check=(name,cond,extra='')=>{results.push({name,ok:!!cond,extra:String(extra)})
    console.log((cond?'PASS ':'FAIL ')+name+(extra?' :: '+extra:''));assert(cond,name+' '+extra)}
  try{
    let ws
    for(let i=0;i<80&&!ws;i++){ws=electron.windows().find(w=>w.url().endsWith('/workspace.html'));if(!ws)await sleep(100)}
    assert(ws,'workspace');await sleep(800)
    const ver=await ws.evaluate(()=>document.getElementById('appVersion')?.textContent)
    check('版本号底部居中显示',ver&&/^V\d+\.\d+/.test(ver),ver)
    fs.mkdirSync(shotDir,{recursive:true})
    const automation=async command=>{
      const info=JSON.parse(fs.readFileSync(path.join(home,'automation.json'),'utf8'))
      const res=await fetch('http://127.0.0.1:'+info.port+'/command',{method:'POST',
        headers:{'content-type':'application/json','x-automation-token':info.token},
        body:JSON.stringify(command)})
      return res.json()
    }
    const winInfo=()=>electron.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().map(w=>({
      title:w.getTitle(),bounds:w.getBounds(),minimized:w.isMinimized(),focused:w.isFocused(),
      focusable:w.isFocusable(),maximized:w.isMaximized(),alwaysOnTop:w.isAlwaysOnTop(),visible:w.isVisible()})))
    const aiWin=async()=>(await winInfo()).find(w=>w.title.includes('FloatTest'))
    const shellWin=()=>electron.windows().find(w=>w.url().endsWith('/browser.html'))
    const pageWin=()=>electron.windows().find(w=>w.url().startsWith(base))
    const findPage=async(sel)=>{for(const w of electron.windows()){
      try{if(await w.evaluate(s=>!!document.querySelector(s),sel))return w}catch{}}return null}
    // capturePage 只抓宿主层不含子视图;验收图按真实布局合成 外壳+网页+胶囊(+顶部条)
    const {execFileSync}=require('node:child_process')
    const composite=(parts,out,w,h)=>{
      const ps=[
        "Add-Type -AssemblyName System.Drawing",
        `$bmp=New-Object System.Drawing.Bitmap(${w},${h})`,
        "$g=[System.Drawing.Graphics]::FromImage($bmp)",
        ...parts.map(pt=>`$im=[System.Drawing.Image]::FromFile('${pt.file.replace(/'/g,"''")}');`+
          `$g.DrawImage($im,${pt.x},${pt.y},$im.Width,$im.Height);$im.Dispose()`),
        `$bmp.Save('${out.replace(/'/g,"''")}',[System.Drawing.Imaging.ImageFormat]::Png)`,
        "$g.Dispose();$bmp.Dispose()"].join(';')
      execFileSync('powershell',['-NoProfile','-ExecutionPolicy','Bypass','-Command',ps],{timeout:30000})
    }
    const tmpShot=async(pageObj,name,opts={})=>{
      const f=path.join(shotDir,'.tmp-'+name+'.png')
      await pageObj.screenshot({path:f,...opts});return f
    }
    const shot=async(titlePart,file)=>{
      const isFloat=titlePart.includes('悬浮窗')
      const out=path.join(shotDir,file);const tmps=[]
      try{
        if(isFloat){
          const fw=(await winInfo()).find(w=>w.title.includes('AI 悬浮窗'))
          const {width:w,height:h}=fw.bounds
          const b64=await electron.evaluate(async({BrowserWindow})=>{
            const win=BrowserWindow.getAllWindows().find(x=>x.getTitle().includes('AI 悬浮窗'))
            return (await win.capturePage()).toPNG().toString('base64')})
          const baseF=path.join(shotDir,'.tmp-base.png');tmps.push(baseF)
          fs.writeFileSync(baseF,Buffer.from(b64,'base64'))
          const parts=[{file:baseF,x:0,y:0}]
          const pg=pageWin();if(pg){const f=await tmpShot(pg,'page');tmps.push(f);parts.push({file:f,x:4,y:4})}
          const cap=await findPage('#capsule')
          if(cap){const f=await tmpShot(cap,'cap',{omitBackground:true});tmps.push(f)
            parts.push({file:f,x:Math.round((w-Math.min(460,Math.max(280,w-24)))/2),y:h-72-4})}
          const top=await findPage('#maxBtn')
          if(top){const f=await tmpShot(top,'top',{omitBackground:true});tmps.push(f);parts.push({file:f,x:0,y:0})}
          composite(parts,out,w,h);return true
        }
        const dims=await shellWin().evaluate(()=>({w:innerWidth,h:innerHeight,
          chrome:document.getElementById('chrome').offsetHeight,
          session:document.body.classList.contains('ai-session')}))
        const shellF=await tmpShot(shellWin(),'shell');tmps.push(shellF)
        const parts=[{file:shellF,x:0,y:0}]
        const pg=pageWin()
        if(pg){const f=await tmpShot(pg,'page');tmps.push(f)
          parts.push({file:f,x:dims.session?4:6,y:dims.chrome})}
        if(dims.session){
          const cap=await findPage('#capsule')
          if(cap){const f=await tmpShot(cap,'cap',{omitBackground:true});tmps.push(f)
            parts.push({file:f,x:Math.round((dims.w-Math.min(460,Math.max(280,dims.w-24)))/2),y:dims.h-72-4})}
        }
        composite(parts,out,dims.w,dims.h);return true
      }catch(e){console.log('shot fail',file,e.message);return false}
      finally{for(const f of tmps)try{fs.rmSync(f,{force:true})}catch{}}
    }

    // 真实场景:用户在主窗口,AI 后台打开不抢焦点
    await ws.bringToFront();await sleep(500)
    // 前台打开:人为状态无特效/无悬浮按钮,自绘窗口按钮在
    console.log('focus before open',await winInfo())
    const opened=await automation({member:'MAIN',action:'open',url:base,human:false})
    console.log('focus after open',await winInfo())
    check('自动化打开',opened.ok===true,JSON.stringify(opened));await sleep(700)
    check('外壳+网页窗口',shellWin()&&pageWin())
    // open 本身是 AI 操作会开会话;先结束会话验人为状态
    await automation({member:'MAIN',action:'sessionEnd'});await sleep(600)
    let fx=await shellWin().evaluate(()=>({aiFxHidden:document.getElementById('aiFx').hidden,
      floatHidden:document.getElementById('floatBtn').hidden,
      winBtns:['winMin','winMax','winClose'].map(id=>!!document.getElementById(id)),
      noCapsuleInShell:!document.getElementById('aiFxCapsule')}))
    check('人为状态无边框/悬浮按钮',fx.aiFxHidden&&fx.floatHidden,JSON.stringify(fx))
    check('自绘最小化/最大化/关闭按钮',fx.winBtns.every(Boolean))
    check('胶囊不在外壳层',fx.noCapsuleInShell)

    // AI 操作 -> 会话持续:边框一圈/胶囊独立视图/锁定/焦点隔离
    console.log('focus before click',await winInfo())
    const c1=await automation({member:'MAIN',action:'click',text:'点我按钮',human:false})
    console.log('focus after click',await winInfo())
    check('AI 点击',c1.ok===true,JSON.stringify(c1));await sleep(600)
    fx=await shellWin().evaluate(()=>{const fb=document.getElementById('floatBtn'),r=fb.getBoundingClientRect()
      const pe=id=>getComputedStyle(document.getElementById(id)).pointerEvents
      return {aiFxHidden:document.getElementById('aiFx').hidden,floatHidden:fb.hidden,
        centerOff:Math.abs(r.left+r.width/2-innerWidth/2),
        locked:document.body.classList.contains('ai-locked'),
        peWinMin:pe('winMin'),peWinMax:pe('winMax'),peWinClose:pe('winClose'),peFloat:pe('floatBtn'),
        peBack:pe('back'),peAddress:pe('address'),
        peTab:getComputedStyle(document.querySelector('.tab')).pointerEvents,
        mainMarginBottom:getComputedStyle(document.querySelector('main')).marginBottom}})
    console.log('session fx',fx)
    check('会话边框持续显示',fx.aiFxHidden===false)
    check('悬浮按钮顶部居中',fx.floatHidden===false&&fx.centerOff<4,'centerOff='+fx.centerOff)
    check('锁定状态',fx.locked===true)
    check('锁定期间窗口控制+悬浮按钮可点',
      [fx.peWinMin,fx.peWinMax,fx.peWinClose,fx.peFloat].every(v=>v==='auto'),JSON.stringify(fx))
    check('锁定期间网页控件挡住但标签可点',fx.peBack==='none'&&fx.peAddress==='none'&&fx.peTab==='auto',JSON.stringify(fx))
    check('底部不再内缩64px',fx.mainMarginBottom!=='64px',fx.mainMarginBottom)
    let aw=await aiWin();console.log('ai win locked',aw)
    check('AI窗口可聚焦但自动化未抢焦点',aw&&aw.focusable===true&&aw.focused===false,JSON.stringify(aw))
    const pageFx=await pageWin().evaluate(()=>!!document.getElementById('__ai_fx'))
    check('页面内无注入特效(单圈)',pageFx===false)
    const mutedAi=await electron.evaluate(({BrowserWindow,webContents})=>{
      const wc=webContents.getAllWebContents().find(w=>w.getURL().startsWith('http://127.0.0.1'))
      return wc?wc.isAudioMuted():null})
    check('AI前台操作网页默认静音',mutedAi===true,String(mutedAi))

    // 胶囊独立视图:底部居中悬浮、不裁切
    const capWin=await findPage('#capsule')
    check('胶囊独立视图存在',!!capWin)
    const cap=await capWin.evaluate(()=>{const c=document.getElementById('capsule'),r=c.getBoundingClientRect()
      return {display:getComputedStyle(c).display,text:document.getElementById('capText').textContent,
        btn:document.getElementById('capBtn').textContent,
        inside:r.top>=0&&r.left>=0&&r.bottom<=innerHeight&&r.right<=innerWidth,
        vw:innerWidth,vh:innerHeight,rect:{x:r.x,y:r.y,w:r.width,h:r.height}}})
    console.log('capsule',cap)
    check('胶囊显示且不裁切',cap.display==='flex'&&cap.inside&&cap.btn==='接管',JSON.stringify(cap))
    await shot('FloatTest','01-前台边框胶囊自绘按钮.png')

    // 悬浮按钮:鼠标接近顶部出现,超时隐藏
    const sw=await shellWin().evaluate(()=>innerWidth)
    await shellWin().mouse.move(sw/2,10);await sleep(350)
    let op=await shellWin().evaluate(()=>getComputedStyle(document.getElementById('floatBtn')).opacity)
    check('鼠标接近顶部悬浮按钮出现',op==='1',op)
    await shot('FloatTest','02-顶部居中悬浮按钮.png')
    await sleep(2200)
    op=await shellWin().evaluate(()=>getComputedStyle(document.getElementById('floatBtn')).opacity)
    check('悬浮按钮超时隐藏',op==='0',op)

    // 锁定:用户点网页按钮不生效
    const before=await pageWin().evaluate(()=>document.getElementById('out').textContent)
    await shellWin().mouse.click(140,173).catch(()=>{});await sleep(500)
    const after=await pageWin().evaluate(()=>document.getElementById('out').textContent)
    check('锁定挡用户点网页',after===before,before+'->'+after)

    // 焦点隔离并发输入:用户窗口打字 + AI 后台 fill,字符不串(应用内合成事件)
    await electron.evaluate(({BrowserWindow})=>{
      const u=new BrowserWindow({width:520,height:320,title:'UserTestWin',show:true,
        webPreferences:{sandbox:true,contextIsolation:true}})
      u.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(
        '<title>UserTest</title><input id=u placeholder="用户输入框" autofocus style="width:300px;height:40px;margin:60px">'))
      u.focus()
    })
    await sleep(700)
    const userWin=electron.windows().find(w=>w.url().startsWith('data:text/html')&&w.url().includes('UserTest'))
      ||await findPage('#u')
    check('用户窗口就绪',!!userWin)
    await userWin.evaluate(()=>{const e=document.getElementById('u');e.focus()})
    const samples=[]
    const poll=setInterval(()=>{winInfo().then(list=>{
      const a=list.find(w=>w.title.includes('FloatTest'))
      const u=list.find(w=>w.title.includes('UserTest'))
      if(a)samples.push({aiFocused:a.focused,aiFocusable:a.focusable,userFocused:u?u.focused:null})
    }).catch(()=>{})},120)
    const aiFill=automation({member:'MAIN',action:'fill',selector:'#inp',value:'AI-12345',human:true})
    await userWin.keyboard.type('USER-67890',{delay:90})
    const fillRes=await aiFill
    clearInterval(poll)
    console.log('concurrent fill',fillRes,'samples',samples.length,
      'aiFocusedEver',samples.some(x=>x.aiFocused),'aiFocusableEver',samples.some(x=>x.aiFocusable))
    check('AI后台fill成功',fillRes.ok===true,JSON.stringify(fillRes))
    const aiVal=await pageWin().evaluate(()=>document.getElementById('inp').value)
    const userVal=await userWin.evaluate(()=>document.getElementById('u').value)
    check('并发输入字符不串',aiVal==='AI-12345'&&userVal==='USER-67890',`ai=${aiVal} user=${userVal}`)
    check('并发期间AI不抢焦点(护栏临时不可激活)',
      samples.length>2&&samples.every(x=>!x.aiFocused),JSON.stringify(samples.slice(0,3)))
    aw=await aiWin()
    check('指令结束恢复可聚焦',aw.focusable===true&&aw.focused===false,JSON.stringify(aw))
    await shot('FloatTest','03-焦点隔离并发输入后.png')

    // 同应用焦点隔离:主窗口输入框聚焦打字时 AI 操作不丢焦点不串字
    await electron.evaluate(({BrowserWindow})=>{
      const w=BrowserWindow.getAllWindows().find(x=>x.getTitle().includes('协作工作台'));if(w)w.focus()})
    await sleep(500)
    await ws.bringToFront();await sleep(400)
    await ws.evaluate(()=>{let e=document.getElementById('chatTest')
      if(!e){e=document.createElement('input');e.id='chatTest';
        e.style.cssText='position:fixed;left:20px;bottom:20px;z-index:9999;width:300px;height:40px'
        document.body.appendChild(e)}e.value='';e.focus()})
    const mainFill=automation({member:'MAIN',action:'fill',selector:'#inp',value:'AI-MAIN-1',human:true})
    await ws.keyboard.type('CHAT-99',{delay:90})
    const mainFillRes=await mainFill;await sleep(400)
    const mainState=await ws.evaluate(()=>({val:document.getElementById('chatTest').value,
      active:document.activeElement&&document.activeElement.id,hasFocus:document.hasFocus()}))
    aw=await aiWin()
    check('主窗口打字时AI不夺焦点不串字',mainFillRes.ok===true&&mainState.val==='CHAT-99'&&
      mainState.active==='chatTest'&&aw.focused===false,JSON.stringify({mainState,aw}))
    await ws.evaluate(()=>{document.getElementById('chatTest').value=''})

    // 弹窗路径:锁定期间 foreground-tab 弹窗不激活不聚焦
    const tabsBefore=(await automation({member:'MAIN',action:'tabs'})).tabs.length
    const popClick=await automation({member:'MAIN',action:'click',text:'弹窗按钮',human:false})
    check('AI点弹窗按钮',popClick.ok===true,JSON.stringify(popClick));await sleep(900)
    const tabsAfter=await automation({member:'MAIN',action:'tabs'})
    aw=await aiWin()
    const activeTab=tabsAfter.tabs.find(t=>t.active)
    console.log('popup tabs',tabsBefore,tabsAfter.tabs.length,activeTab,aw)
    check('弹窗建后台标签不切走AI标签',
      tabsAfter.tabs.length===tabsBefore+1&&activeTab&&!activeTab.url.includes('popup'),JSON.stringify(tabsAfter.tabs))
    check('弹窗后AI窗口未抢焦点',aw.focusable===true&&aw.focused===false)

    // 自绘最大化/还原 + 图标同步(锁定期间可点)
    await shellWin().evaluate(()=>document.getElementById('winMax').click());await sleep(700)
    aw=await aiWin()
    let maxTitle=await shellWin().evaluate(()=>document.getElementById('winMax').title)
    check('锁定期间最大化可点+图标同步还原',aw.maximized===true&&maxTitle==='还原'&&aw.focusable===true,JSON.stringify({aw,maxTitle}))
    await shot('FloatTest','04-最大化边框完整.png')
    await shellWin().evaluate(()=>document.getElementById('winMax').click());await sleep(700)
    aw=await aiWin();maxTitle=await shellWin().evaluate(()=>document.getElementById('winMax').title)
    check('还原+图标同步最大化',aw.maximized===false&&maxTitle==='最大化')

    // 接管:解锁+恢复可聚焦+聚焦;交还:重新锁定+不可聚焦
    await capWin.evaluate(()=>document.getElementById('capBtn').click());await sleep(600)
    fx=await shellWin().evaluate(()=>({locked:document.body.classList.contains('ai-locked')}))
    aw=await aiWin()
    check('接管解锁+恢复可聚焦',fx.locked===false&&aw.focusable===true,JSON.stringify(aw))
    const cap2=await capWin.evaluate(()=>({btn:document.getElementById('capBtn').textContent,
      text:document.getElementById('capText').textContent}))
    check('接管胶囊变交还',cap2.btn==='交还',JSON.stringify(cap2))
    const pausedClick=await automation({member:'MAIN',action:'click',text:'点我按钮',human:false})
    check('接管暂停AI',pausedClick.paused===true,JSON.stringify(pausedClick))
    const focusBeforeReturn=(await aiWin()).focused
    await capWin.evaluate(()=>document.getElementById('capBtn').click());await sleep(600)
    fx=await shellWin().evaluate(()=>({locked:document.body.classList.contains('ai-locked')}))
    aw=await aiWin()
    check('交还重新锁定+不主动改变层级',fx.locked===true&&aw.focusable===true&&aw.focused===focusBeforeReturn,JSON.stringify(aw))

    // 悬浮:纯网页小窗右下角,主窗口隐藏,胶囊/锁定分离,悬停最大化恢复
    const fl=await automation({member:'MAIN',action:'setMode',mode:'float'})
    check('切悬浮',fl.mode==='float',JSON.stringify(fl));await sleep(900)
    let wins=await winInfo();console.log('float wins',JSON.stringify(wins))
    const fw=wins.find(w=>w.title.includes('AI 悬浮窗'))
    check('悬浮纯网页小窗',fw&&fw.visible&&fw.alwaysOnTop&&fw.bounds.width<=560,JSON.stringify(fw))
    check('悬浮窗可聚焦未抢焦点',fw.focusable===true&&fw.focused===false)
    const mainW=wins.find(w=>w.title.includes('FloatTest'))
    check('悬浮时主窗口隐藏',mainW&&!mainW.visible)
    const topWin=await findPage('#maxBtn')
    check('悬浮顶部条独立视图',!!topWin)
    await topWin.mouse.move(fw.bounds.width-30,20);await sleep(500)
    const maxOp=await topWin.evaluate(()=>getComputedStyle(document.getElementById('maxBtn')).opacity)
    check('悬浮悬停恢复按钮出现',maxOp==='1',maxOp)
    const rb=await topWin.evaluate(()=>{const b=document.getElementById('maxBtn'),r=b.getBoundingClientRect(),c=getComputedStyle(b)
      return {text:b.textContent.trim(),centerOff:Math.abs(r.left+r.width/2-innerWidth/2),bg:c.backgroundColor,
        border:c.borderTopColor,radius:c.borderTopLeftRadius,color:c.color}})
    check('恢复按钮白胶囊蓝边顶部居中',rb.text.includes('恢复窗口')&&rb.centerOff<4&&rb.bg==='rgb(255, 255, 255)'&&rb.border==='rgb(5, 104, 221)',JSON.stringify(rb))
    const capFloat=await capWin.evaluate(()=>{const c=document.getElementById('capsule'),r=c.getBoundingClientRect()
      return {display:getComputedStyle(c).display,inside:r.top>=0&&r.bottom<=innerHeight&&r.left>=0&&r.right<=innerWidth}})
    check('悬浮胶囊不裁切',capFloat.display==='flex'&&capFloat.inside,JSON.stringify(capFloat))
    await shot('AI 悬浮窗','05-悬浮纯网页胶囊边框.png')
    await topWin.evaluate(()=>document.getElementById('maxBtn').click())
    await sleep(900);wins=await winInfo()
    check('悬浮恢复前台',!wins.find(w=>w.title.includes('AI 悬浮窗'))&&
      wins.find(w=>w.title.includes('FloatTest')&&w.visible),JSON.stringify(wins))

    // 标准最小化(自绘按钮,锁定期间):缩任务栏,AI继续不拉回
    await shellWin().evaluate(()=>document.getElementById('winMin').click());await sleep(700)
    aw=await aiWin();check('自绘最小化到任务栏',aw&&aw.minimized===true,JSON.stringify(aw))
    const c3=await automation({member:'MAIN',action:'click',text:'点我按钮',human:false})
    check('最小化AI继续',c3.ok===true&&c3.windowMinimized===true,JSON.stringify(c3))
    aw=await aiWin();check('最小化不拉回',aw.minimized===true&&aw.focused===false)
    await electron.evaluate(({BrowserWindow})=>{
      const w=BrowserWindow.getAllWindows().find(x=>x.getTitle().includes('FloatTest'))
      if(w){w.restore();w.showInactive()}})
    await sleep(700);aw=await aiWin()
    check('任务栏恢复',aw&&!aw.minimized&&aw.visible,JSON.stringify(aw))
    await shot('FloatTest','06-最小化恢复后.png')

    // 第2/5项:AI 新建标签活动跟随;用户手动切标签不中断,AI 下一步切回操作标签
    const aiTab1=(await automation({member:'MAIN',action:'tabs'})).tabs.find(t=>t.active)
    const opened2=await automation({member:'MAIN',action:'newTab',url:base+'?ai2=1',human:false})
    check('AI新建标签',opened2.ok===true,JSON.stringify(opened2));await sleep(800)
    let tabList=(await automation({member:'MAIN',action:'tabs'})).tabs
    check('活动标签跟随AI新标签',tabList.find(t=>t.active)?.tabId===opened2.tabId,JSON.stringify(tabList))
    await shellWin().evaluate(id=>{const el=[...document.querySelectorAll('.tab')][0];el&&el.click()},aiTab1.tabId)
    await sleep(600)
    tabList=(await automation({member:'MAIN',action:'tabs'})).tabs
    check('用户手动切换标签成功',tabList.find(t=>t.active)?.tabId!==opened2.tabId,JSON.stringify(tabList))
    const outBefore=await pageWin().evaluate(()=>document.getElementById('out').textContent)
    const cBack=await automation({member:'MAIN',action:'click',tabId:opened2.tabId,text:'点我按钮',human:false})
    check('AI在原标签继续操作',cBack.ok===true,JSON.stringify(cBack));await sleep(500)
    tabList=(await automation({member:'MAIN',action:'tabs'})).tabs
    check('AI操作时活动标签切回',tabList.find(t=>t.active)?.tabId===opened2.tabId,JSON.stringify(tabList))

    // 第1项:用户点击 AI 窗口置顶聚焦;切到别的窗口后 AI 操作不自己跳顶层
    await electron.evaluate(({BrowserWindow})=>{
      const u=BrowserWindow.getAllWindows().find(w=>w.getTitle().includes('UserTest'));if(u)u.focus()})
    await sleep(500)
    const cNoTop=await automation({member:'MAIN',action:'click',tabId:opened2.tabId,text:'点我按钮',human:false})
    await sleep(400);aw=await aiWin()
    check('AI操作不自己跳顶层抢焦点',cNoTop.ok===true&&aw.focused===false,JSON.stringify(aw))
    await shellWin().bringToFront();await sleep(700) // 合成点击不激活OS窗口,以选中窗口模拟用户点击置顶
    aw=await aiWin()
    check('用户点击AI窗口置顶聚焦',aw.focused===true&&aw.focusable===true,JSON.stringify(aw))
    await electron.evaluate(({BrowserWindow})=>{
      const u=BrowserWindow.getAllWindows().find(w=>w.getTitle().includes('UserTest'));if(u)u.focus()})
    await sleep(500);aw=await aiWin()
    check('点别的窗口AI自然退层',aw.focused===false,JSON.stringify(aw))

    // 第4项:用户在 AI 窗口点 + 新建 -> 独立用户窗口,AI 标签不变
    const aiTabsBefore=(await automation({member:'MAIN',action:'tabs'})).tabs.length
    const shellsBefore=electron.windows().filter(w=>w.url().endsWith('/browser.html')).length
    await shellWin().evaluate(()=>document.getElementById('newTab').click());await sleep(1200)
    const shellsAfter=electron.windows().filter(w=>w.url().endsWith('/browser.html')).length
    const aiTabsAfter=(await automation({member:'MAIN',action:'tabs'})).tabs.length
    check('用户新建独立窗口不进AI窗口',shellsAfter===shellsBefore+1&&aiTabsAfter===aiTabsBefore,
      JSON.stringify({shellsBefore,shellsAfter,aiTabsBefore,aiTabsAfter}))
    await shot('FloatTest','08-用户独立窗口与AI窗口隔离.png')

    // 会话结束:边框/胶囊/悬浮按钮关闭,解锁+可聚焦
    const end=await automation({member:'MAIN',action:'sessionEnd'})
    check('会话结束指令',end.ok===true,JSON.stringify(end));await sleep(700)
    fx=await shellWin().evaluate(()=>({aiFxHidden:document.getElementById('aiFx').hidden,
      floatHidden:document.getElementById('floatBtn').hidden,
      locked:document.body.classList.contains('ai-locked')}))
    aw=await aiWin()
    check('会话结束特效关闭解锁',fx.aiFxHidden&&fx.floatHidden&&!fx.locked,JSON.stringify(fx))
    check('会话结束恢复可聚焦',aw.focusable===true,JSON.stringify(aw))
    await shot('FloatTest','07-会话结束恢复.png')
    // 崩溃复现:AI 会话中关闭窗口,定时推送不再抛未捕获异常,应用存活
    const reopened=await automation({member:'MAIN',action:'open',url:base,human:false})
    check('崩溃复现前重开AI窗口',reopened.ok===true,JSON.stringify(reopened));await sleep(600)
    await electron.evaluate(({BrowserWindow})=>{
      for(const w of BrowserWindow.getAllWindows())
        if(w.getTitle().includes('FloatTest'))w.close()})
    await sleep(1800)
    const alive=await ws.evaluate(()=>!!document.getElementById('appVersion')).catch(()=>false)
    check('关窗后定时推送不崩',alive===true)
    fs.writeFileSync(path.join(shotDir,'断言结果.json'),JSON.stringify(results,null,2))
    console.log('ALL PASS',results.length)
  }finally{
    await electron.close().catch(()=>{})
    server.close()
    try{fs.rmSync(home,{recursive:true,force:true})}catch{}
  }
}
main().catch(e=>{console.error('FAIL',e);process.exit(1)})
