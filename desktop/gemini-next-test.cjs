'use strict'
// Gemini 登录验收(隔离 partition):只输入邮箱点下一步,不输密码不登录。
// 邮箱经环境变量传入,不写文件、不打印(输出统一脱敏)。
const {app,BrowserWindow,ipcMain}=require('electron')
const path=require('node:path'),os=require('node:os'),fs=require('node:fs')
const {installUserAgentFallback,prefs,cleanUserAgent}=require('./sessions.cjs')
installUserAgentFallback()
const email=process.env.GEMINI_TEST_EMAIL||''
if(!email){console.error('NO_EMAIL_ENV');process.exit(2)}
const redact=s=>String(s||'').split(email).join('[email]')
  .split(email.split('@')[0]).join('[user]')
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'gemini-next-test-'))
app.setPath('userData',tmp);app.setPath('sessionData',tmp)
app.enableSandbox()
ipcMain.handle('site-credential-offer',()=>({accounts:[]}))
ipcMain.handle('site-credential-fill',()=>null)
ipcMain.on('site-credential-captured',()=>{})
ipcMain.on('ai-takeover',()=>{})
ipcMain.on('muse-signal',()=>{})
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
async function load(wc,url,timeout=60000){
  const p=new Promise(resolve=>{
    const to=setTimeout(()=>resolve('timeout'),timeout)
    wc.once('did-finish-load',()=>{clearTimeout(to);resolve('finish')})
    wc.once('did-fail-load',(e,code,desc,validated,isMain)=>{
      if(isMain){clearTimeout(to);resolve('fail '+code+' '+desc)}})
  })
  wc.loadURL(url).catch(()=>{})
  return p
}
async function rectOf(wc,expr){
  return wc.executeJavaScript(`(()=>{const el=${expr};if(!el)return null;
    el.scrollIntoView({block:'center'});const r=el.getBoundingClientRect();
    return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2),w:r.width,h:r.height}})()`)
    .catch(()=>null)
}
function clickAt(wc,pt){
  wc.sendInputEvent({type:'mouseMove',x:pt.x,y:pt.y})
  wc.sendInputEvent({type:'mouseDown',x:pt.x,y:pt.y,button:'left',clickCount:1})
  wc.sendInputEvent({type:'mouseUp',x:pt.x,y:pt.y,button:'left',clickCount:1})
}
app.whenReady().then(async()=>{
  console.log('UA',cleanUserAgent())
  const win=new BrowserWindow({show:false,width:1280,height:900,
    webPreferences:{...prefs('gemini-next-test-'+Date.now()),
      preload:path.join(__dirname,'observe.cjs')}})
  const wc=win.webContents
  wc.on('did-start-navigation',e=>{if(e.isMainFrame)console.log('NAV_START',redact(e.url.split('?')[0]),'ua=',wc.getUserAgent())})
  wc.on('did-navigate',(e,url)=>console.log('NAV_DONE',redact(url.split('?')[0]),'ua=',wc.getUserAgent()))
  wc.on('render-process-gone',(e,d)=>console.log('RENDER_GONE',JSON.stringify(d)))
  wc.on('unresponsive',()=>console.log('UNRESPONSIVE'))
  let r=await load(wc,'https://gemini.google.com/')
  await sleep(5000)
  console.log('GEMINI_LOAD',r,redact(wc.getURL()))
  // 点 Gemini 页的「登录」进 Google 登录流;找不到则直达同一登录流。
  let pt=await rectOf(wc,`[...document.querySelectorAll('a,button')].find(e=>/^(登录|登入|Sign in)$/.test((e.innerText||'').trim())&&e.getBoundingClientRect().width>0)`)
  if(pt){clickAt(wc,pt);console.log('CLICKED_GEMINI_SIGNIN');await sleep(6000)}
  else{
    console.log('NO_SIGNIN_BUTTON_DIRECT')
    r=await load(wc,'https://accounts.google.com/ServiceLogin?continue=https%3A%2F%2Fgemini.google.com%2F')
    await sleep(4000)
  }
  console.log('AT_LOGIN',redact(wc.getURL().split('?')[0]))
  // 等邮箱输入框
  let inputPt=null
  for(let i=0;i<30&&!inputPt;i++){
    inputPt=await rectOf(wc,`document.querySelector('input[name=identifier],input[type=email]')`)
    if(!inputPt)await sleep(1000)
  }
  if(!inputPt){console.log('VERDICT INCONCLUSIVE no identifier input');app.exit(3)}
  clickAt(wc,inputPt);await sleep(600)
  for(const ch of email){
    wc.sendInputEvent({type:'char',keyCode:ch})
    await sleep(35)
  }
  await sleep(500)
  let len=await wc.executeJavaScript(
    `document.querySelector('input[name=identifier],input[type=email]')?.value.length||0`)
  console.log('TYPED_LEN',len,'EXPECTED_LEN',email.length)
  if(len!==email.length){
    // 兜底:CDP 真实文本插入(仅测试脚本,不进应用)
    console.log('FALLBACK_CDP_INSERT')
    wc.debugger.attach('1.3')
    await wc.debugger.sendCommand('Input.insertText',{text:email})
    await sleep(500)
    len=await wc.executeJavaScript(
      `document.querySelector('input[name=identifier],input[type=email]')?.value.length||0`)
    console.log('TYPED_LEN_AFTER_CDP',len)
    try{wc.debugger.detach()}catch{}
  }
  const nextPt=await rectOf(wc,`[...document.querySelectorAll('button')].find(e=>/^(下一步|Next)$/.test((e.innerText||'').trim()))`)
  if(!nextPt){console.log('VERDICT INCONCLUSIVE no next button');app.exit(3)}
  clickAt(wc,nextPt)
  console.log('CLICKED_NEXT')
  // 等结果:密码步 / 拒绝页 / 验证码
  let info=null
  for(let i=0;i<25;i++){
    await sleep(1000)
    info=await wc.executeJavaScript(`({href:location.href,title:document.title,
      text:(document.body?document.body.innerText:'').replace(/\\s+/g,' ').slice(0,800),
      pwVisible:[...document.querySelectorAll('input[type=password]')].some(e=>e.getBoundingClientRect().width>0&&e.name!=='hiddenPassword'),
      inputs:[...document.querySelectorAll('input')].filter(e=>e.getBoundingClientRect().width>0).map(e=>e.type+'/'+e.name)})`)
      .catch(()=>null)
    if(!info)continue
    const t=info.text
    if(info.pwVisible||/不安全|不支持|may not be secure|Couldn't sign you in|无法登录|验证您的身份|Verify it|recaptcha|我不是机器人/i.test(t))break
  }
  const text=redact(info?.text)
  console.log('FINAL_URL',redact((info?.href||'').split('?')[0]))
  console.log('FINAL_TITLE',redact(info?.title))
  console.log('FINAL_INPUTS',JSON.stringify(info?.inputs))
  console.log('FINAL_TEXT',text)
  const rejected=/不安全|不支持此浏览器|may not be secure|Couldn't sign you in|浏览器或应用/i.test(text)
  if(rejected)console.log('VERDICT FAIL browser-rejected')
  else if(info?.pwVisible)console.log('VERDICT PASS reached-password-step-no-rejection')
  else console.log('VERDICT INCONCLUSIVE other-step')
  app.quit()
}).catch(e=>{console.error('FAIL',redact(e&&e.stack||e));app.exit(1)})
