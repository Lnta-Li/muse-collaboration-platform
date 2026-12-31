'use strict'
// 浏览器身份一致性真机测试:与成员视图完全相同的 prefs()+observe preload,
// 内存隔离 partition(不碰任何账号数据)。断言 UA 字符串 / Client Hints
// 请求头 / navigator.userAgentData / languages / webdriver / plugins
// 在主 frame、子 frame、请求头三处一致,且为缩减版纯 Chrome 身份。
// UA_TEST_GOOGLE=1 时另外实测到达 Google 登录页(不输入任何凭据)。
const {app,BrowserWindow}=require('electron')
const http=require('node:http'),path=require('node:path'),os=require('node:os'),fs=require('node:fs')
const assert=require('node:assert/strict')
const {installUserAgentFallback,prefs,cleanUserAgent,acceptLanguages,
  clientHintBrands,googleSigninHost,getNativeUserAgent}=require('./sessions.cjs')
installUserAgentFallback()
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'ua-identity-test-'))
app.setPath('userData',tmp);app.setPath('sessionData',tmp)
app.enableSandbox()
const seen=[]
const server=http.createServer((req,res)=>{
  seen.push({url:req.url,headers:req.headers})
  res.setHeader('content-type','text/html;charset=utf-8')
  if(req.url.startsWith('/frame'))return res.end('<!doctype html><title>frame</title><input type=password>')
  res.end('<!doctype html><title>probe</title><iframe src="/frame"></iframe>')
})
const COLLECT=`(async()=>{
  const nav=navigator
  let high=null;try{high=await nav.userAgentData?.getHighEntropyValues(['fullVersionList','platformVersion','architecture','bitness','wow64'])}catch(e){high={error:String(e)}}
  return {href:location.href,ua:nav.userAgent,platform:nav.platform,vendor:nav.vendor,
    webdriver:nav.webdriver,language:nav.language,languages:nav.languages,
    plugins:[...nav.plugins].map(p=>p.name),pdfViewerEnabled:nav.pdfViewerEnabled,
    brands:nav.userAgentData?.brands||null,mobile:nav.userAgentData?.mobile,
    uaPlatform:nav.userAgentData?.platform,high,
    processType:typeof process,requireType:typeof require}
})()`
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
async function load(wc,url,timeout=45000){
  const p=new Promise(resolve=>{
    const to=setTimeout(()=>resolve('timeout'),timeout)
    wc.once('did-finish-load',()=>{clearTimeout(to);resolve('finish')})
    wc.once('did-fail-load',(e,code,desc,validated,isMain)=>{
      if(isMain){clearTimeout(to);resolve('fail '+code+' '+desc)}})
  })
  wc.loadURL(url).catch(()=>{})
  return p
}
app.whenReady().then(async()=>{
  const major=parseInt(process.versions.chrome,10)
  console.log('CHROME',process.versions.chrome,'ELECTRON',process.versions.electron)
  console.log('CLEAN_UA',cleanUserAgent())
  console.log('ACCEPT_LANGS',acceptLanguages())
  assert.ok(new RegExp('Chrome/'+major+'\\.0\\.0\\.0 Safari/537\\.36$').test(cleanUserAgent()),
    'reduced UA version')
  assert.ok(!/Electron|Muse|WorkBuddy/i.test(cleanUserAgent()),'no app/Electron token')
  assert.ok(/Electron\//.test(getNativeUserAgent()),'native Electron UA captured for Google sign-in: '+getNativeUserAgent())
  assert.ok(googleSigninHost('https://accounts.google.com/v3/signin/identifier'),'signin host')
  assert.ok(googleSigninHost('https://accounts.youtube.com/'),'youtube signin host')
  assert.ok(!googleSigninHost('https://gemini.google.com/'),'gemini stays plain Chrome')
  assert.ok(!googleSigninHost('https://accounts.google.com.evil.example/'),'lookalike host rejected')
  await new Promise(r=>server.listen(0,'127.0.0.1',r))
  const port=server.address().port
  const win=new BrowserWindow({show:false,width:1280,height:800,
    webPreferences:{...prefs('ua-identity-test-'+Date.now()),
      preload:path.join(__dirname,'observe.cjs')}})
  const wc=win.webContents
  assert.equal(wc.getUserAgent(),cleanUserAgent(),'webContents UA')
  assert.equal(wc.session.getUserAgent(),cleanUserAgent(),'session UA')
  assert.equal(await load(wc,'http://127.0.0.1:'+port+'/'),'finish','local load')
  await sleep(600)
  const main=await wc.executeJavaScript(COLLECT)
  console.log('MAIN',JSON.stringify(main))
  const frames=wc.mainFrame.framesInSubtree
  assert.ok(frames.length>=2,'subframe present')
  const sub=await frames[1].executeJavaScript(COLLECT)
  console.log('SUBFRAME',JSON.stringify(sub))
  for(const [label,info] of [['main',main],['subframe',sub]]){
    assert.equal(info.ua,cleanUserAgent(),label+' navigator.userAgent')
    assert.equal(info.webdriver,false,label+' webdriver false')
    assert.ok(info.plugins.length>=5&&info.plugins.includes('PDF Viewer'),
      label+' PDF plugins present: '+info.plugins.join(','))
    assert.equal(info.pdfViewerEnabled,true,label+' pdfViewerEnabled')
    assert.deepEqual(info.languages,acceptLanguages().split(','),
      label+' navigator.languages == Accept-Language list')
    assert.deepEqual(info.brands,clientHintBrands(),
      label+' JS brands == header brand source')
    assert.equal(info.mobile,false,label+' userAgentData.mobile')
    assert.equal(info.processType,'undefined',label+' no process in main world')
    assert.equal(info.requireType,'undefined',label+' no require in main world')
  }
  assert.ok(seen.length>=2,'requests captured')
  for(const req of seen){
    console.log('REQ',req.url,JSON.stringify(req.headers))
    assert.equal(req.headers['user-agent'],cleanUserAgent(),'wire UA '+req.url)
    const expected=clientHintBrands().map(b=>'"'+b.brand+'";v="'+b.version+'"').join(', ')
    assert.equal(req.headers['sec-ch-ua'],expected,'wire sec-ch-ua mirrors JS brands '+req.url)
    assert.equal(req.headers['sec-ch-ua-mobile'],'?0','wire sec-ch-ua-mobile')
    assert.equal(req.headers['sec-ch-ua-platform'],'"'+main.uaPlatform+'"',
      'wire sec-ch-ua-platform == JS platform')
    const wireLangs=(req.headers['accept-language']||'').split(',')
      .map(s=>s.split(';')[0].trim())
    assert.deepEqual(wireLangs,main.languages,'wire Accept-Language == navigator.languages')
  }
  console.log('PASS ua identity main/subframe/headers consistent')
  if(process.env.UA_TEST_GOOGLE==='1'){
    for(const url of ['https://gemini.google.com/',
      'https://accounts.google.com/ServiceLogin?continue=https%3A%2F%2Fgemini.google.com%2F']){
      const r=await load(wc,url,60000)
      await sleep(5000)
      let info=null
      try{info=await wc.executeJavaScript(`({href:location.href,title:document.title,
        text:(document.body?document.body.innerText:'').replace(/\\s+/g,' ').slice(0,500),
        inputs:[...document.querySelectorAll('input')].map(i=>({type:i.type,name:i.name,autocomplete:i.autocomplete})),
        ua:navigator.userAgent,brands:navigator.userAgentData?.brands})`)}
      catch(e){info={error:String(e)}}
      console.log('GOOGLE',url,r,JSON.stringify(info))
    }
  }
  server.close();app.quit()
}).catch(e=>{console.error('FAIL',e);app.exit(1)})
