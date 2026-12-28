'use strict'
const {app,BrowserWindow,ipcMain}=require('electron')
const http=require('node:http'),path=require('node:path')
const accounts=[{login:'Linwan54',password:'pw-one-123456'},{login:'second@example.invalid',password:'pw-two-123456'}]
let captured=[]
ipcMain.handle('site-credential-offer',(e,o)=>{return{accounts:accounts.map(a=>a.login)}})
ipcMain.handle('site-credential-fill',(e,origin,login)=>accounts.find(a=>a.login===login)||accounts[0])
ipcMain.on('site-credential-captured',(e,d)=>captured.push(d))
const page=body=>`<!doctype html><meta charset=utf-8><body style="font-family:sans-serif;padding:40px">${body}</body>`
const routes={
 '/same':page(`<h1>同页登录</h1><form id=f><p><input id=u placeholder="电子邮箱或用户名" style="width:320px;height:36px"></p><p><input id=p type=password placeholder="密码" style="width:320px;height:36px"></p><button id=go>登录</button></form><script>f.onsubmit=e=>e.preventDefault()</script>`),
 '/multi':page(`<h1>多步登录</h1><div id=step><p><input id=u placeholder="电子邮箱或用户名" style="width:320px;height:36px"></p><button id=next>继续</button></div>
 <script>next.onclick=()=>{step.innerHTML='<p><input id=u2 readonly value="'+u.value+'" style="width:320px;height:36px"></p><p><input id=p type=password placeholder="密码" autofocus style="width:320px;height:36px"></p><button id=go>继续</button>';p.focus()}</script>`),
 '/framepage':page(`<h1>iframe登录</h1><iframe id=fr src="/same" style="width:520px;height:340px;border:1px solid #ccc"></iframe>`)
}
const server=http.createServer((req,res)=>{res.setHeader('content-type','text/html;charset=utf-8');res.end(routes[req.url]||'404')})
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
let failures=0
const check=(name,ok,extra='')=>{console.log((ok?'PASS ':'FAIL ')+name+(extra?' '+extra:''));if(!ok)failures++}
app.whenReady().then(async()=>{
 await new Promise(r=>server.listen(0,'127.0.0.1',r))
 const base='http://127.0.0.1:'+server.address().port
 const win=new BrowserWindow({width:1100,height:800,show:false,webPreferences:{
   sandbox:true,contextIsolation:true,nodeIntegration:false,nodeIntegrationInSubFrames:true,
   preload:path.join(__dirname,'observe.cjs')}})
 const wc=win.webContents
 wc.on('console-message',(e,l,m)=>console.log('PAGE',l,m))
 wc.on('preload-error',(e,path,err)=>console.log('PRELOAD-ERROR',path,err.message))
 const js=s=>wc.executeJavaScript(s)
 const clickEl=async expr=>{const pt=await js(`(()=>{const el=${expr};const r=el.getBoundingClientRect();return{x:Math.round(r.left+Math.min(30,r.width/2)),y:Math.round(r.top+r.height/2)}})()`)
   wc.sendInputEvent({type:'mouseDown',x:pt.x,y:pt.y,button:'left',clickCount:1})
   wc.sendInputEvent({type:'mouseUp',x:pt.x,y:pt.y,button:'left',clickCount:1});await sleep(550)}
 try{
  // --- multi-step (X style) ---
  await wc.loadURL(base+'/multi');await sleep(400)
  const pt=await js(`(()=>{const r=document.getElementById('u').getBoundingClientRect();return{x:Math.round(r.left+20),y:Math.round(r.top+10)}})()`)
  wc.sendInputEvent({type:'mouseDown',x:pt.x,y:pt.y,button:'left',clickCount:1})
  wc.sendInputEvent({type:'mouseUp',x:pt.x,y:pt.y,button:'left',clickCount:1})
  await sleep(600)
  let r=await js(`(()=>{const b=document.querySelector('[data-lab-credential-box]'),u=document.getElementById('u');
    if(!b)return null;const br=b.getBoundingClientRect(),ur=u.getBoundingClientRect();
    return {items:[...b.querySelectorAll('[data-lab-credential-item]')].map(i=>i.dataset.labCredentialItem),
      gap:Math.round(br.top-ur.bottom),leftGap:Math.round(Math.abs(br.left-ur.left))}})()`)
  check('multi step1 dropdown beside username field',!!r&&r.items.length===2&&r.gap>=0&&r.gap<24&&r.leftGap<24,JSON.stringify(r))
  await js(`document.querySelector('[data-lab-credential-item="Linwan54"]').click()`);await sleep(400)
  check('multi step1 fills username',await js(`document.getElementById('u').value`)==='Linwan54')
  await js(`document.getElementById('next').click()`);await sleep(700)
  r=await js(`(()=>{const b=document.querySelector('[data-lab-credential-box]'),p=document.getElementById('p');
    if(!b||!p)return null;const br=b.getBoundingClientRect(),pr=p.getBoundingClientRect();
    return {items:[...b.querySelectorAll('[data-lab-credential-item]')].map(i=>i.dataset.labCredentialItem),
      gap:Math.round(br.top-pr.bottom),active:document.activeElement===p}})()`)
  check('multi step2 password dropdown appears beside password field',!!r&&r.items[0]==='Linwan54'&&r.gap>=0&&r.gap<24,JSON.stringify(r))
  await js(`document.querySelector('[data-lab-credential-item="Linwan54"]').click()`);await sleep(400)
  check('multi step2 fills password',await js(`document.getElementById('p').value`)==='pw-one-123456')
  check('multi step2 keeps username',await js(`document.getElementById('u2').value`)==='Linwan54')
  await js(`document.getElementById('go').click()`);await sleep(300)
  check('multi capture sends login+password',captured.some(c=>c.login==='Linwan54'&&c.password==='pw-one-123456'),JSON.stringify(captured.map(c=>c.login)))
  // Escape / blur hides
  await clickEl(`document.getElementById('p')`)
  wc.sendInputEvent({type:'keyDown',keyCode:'Escape'});wc.sendInputEvent({type:'keyUp',keyCode:'Escape'});await sleep(250)
  check('Escape hides dropdown',await js(`!document.querySelector('[data-lab-credential-box]')`))
  // --- same-page ---
  captured=[]
  await wc.loadURL(base+'/same');await sleep(400)
  await clickEl(`document.getElementById('u')`)
  await js(`document.querySelector('[data-lab-credential-item="second@example.invalid"]').click()`);await sleep(400)
  r=await js(`({u:document.getElementById('u').value,p:document.getElementById('p').value})`)
  check('same-page multi-account pick fills both',r.u==='second@example.invalid'&&r.p==='pw-two-123456',JSON.stringify(r))
  await js(`document.getElementById('go').click()`);await sleep(300)
  check('same-page capture',captured.some(c=>c.login==='second@example.invalid'))
  // password-field focus also offers
  await js(`document.getElementById('p').value=''`);await clickEl(`document.getElementById('p')`)
  check('same-page password focus offers dropdown',await js(`!!document.querySelector('[data-lab-credential-box]')`))
  // --- iframe ---
  await wc.loadURL(base+'/framepage');await sleep(800)
  const ipt=await js(`(()=>{const f=document.getElementById('fr'),fr=f.getBoundingClientRect(),r=f.contentDocument.getElementById('u').getBoundingClientRect();return{x:Math.round(fr.left+r.left+20),y:Math.round(fr.top+r.top+10)}})()`)
  wc.sendInputEvent({type:'mouseDown',x:ipt.x,y:ipt.y,button:'left',clickCount:1})
  wc.sendInputEvent({type:'mouseUp',x:ipt.x,y:ipt.y,button:'left',clickCount:1});await sleep(700)
  r=await js(`(()=>{const d=document.getElementById('fr').contentDocument;const b=d.querySelector('[data-lab-credential-box]');
    return b?b.querySelectorAll('[data-lab-credential-item]').length:0})()`)
  check('iframe login dropdown',r===2,'items='+r)
  await js(`document.getElementById('fr').contentDocument.querySelector('[data-lab-credential-item="Linwan54"]').click()`);await sleep(400)
  r=await js(`(()=>{const d=document.getElementById('fr').contentDocument;return{u:d.getElementById('u').value,p:d.getElementById('p').value}})()`)
  check('iframe fills both',r.u==='Linwan54'&&r.p==='pw-one-123456',JSON.stringify(r))
 }catch(e){console.log('FAIL harness error',e.message);failures++}
 console.log(failures?'RESULT FAIL '+failures:'RESULT ALL PASS')
 app.exit(failures?1:0)
})
