'use strict'
// 本地自动化接口:仅回环监听+令牌,供 Muse 经本机桥/内置中继操控成员内建浏览器。
// 真实输入路径(yo 2026-12-28 约定):元素定位只用于算坐标,点击/输入全部走
// 真实鼠标键盘事件(CDP Input 通道,isTrusted,不激活窗口抢用户焦点),禁止 DOM 直接赋值/execCommand
// 指令化完成输入。富文本框先真实点击聚焦,再真实键盘逐字输入或真实粘贴。
// 文件访问限账号白名单;发布/发送动作默认拦截,停在发布前等确认。
const http=require('node:http'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto')
function insideWhitelist(file,dirs){
  let real
  try{real=fs.realpathSync(file)}catch{return null}
  if(!fs.statSync(real).isFile())return null
  for(const dir of dirs||[]){
    let base
    try{base=fs.realpathSync(dir)}catch{continue}
    const rel=path.relative(base,real)
    if(rel&&!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel))return real
    if(rel==='')return null
  }
  return null
}
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const rand=(a,b)=>a+Math.random()*(b-a)
async function waitLoad(wc,timeout=20000){
  const t0=Date.now()
  while(wc.isLoading()&&Date.now()-t0<timeout)await sleep(200)
  await sleep(300)
}
// 页面侧只做定位与状态读取,不做输入动作。
function pageScript(kind,arg){
  return `(()=>{const arg=${JSON.stringify(arg)};
   const vis=e=>{if(!e||!e.getClientRects().length)return false;const s=getComputedStyle(e);
     return s.visibility!=='hidden'&&s.display!=='none'&&+s.opacity!==0};
   // 递归收集元素,穿透 open shadow root(含嵌套)
   const collect=(root,out,depth)=>{
     if(depth>12)return out;
     let els;try{els=root.querySelectorAll('*')}catch{return out}
     for(const e of els){out.push(e);if(e.shadowRoot)collect(e.shadowRoot,out,depth+1)}
     return out};
   const all=()=>collect(document,[],0);
   const label=e=>[(e.getAttribute&&e.getAttribute('aria-label'))||'',e.title||'',
     e.placeholder||'',(e.innerText||'').trim(),e.value||'',
     (e.getAttribute&&e.getAttribute('data-tooltip'))||''].join(' ').trim();
   const interactive=e=>{const t=e.tagName;
     return t==='BUTTON'||t==='A'||t==='INPUT'||t==='TEXTAREA'||t==='SELECT'||
       e.isContentEditable||(e.getAttribute&&['button','link','textbox','tab','menuitem','checkbox','radio','switch'].includes(e.getAttribute('role')))||
       (e.getAttribute&&e.getAttribute('tabindex')!=null&&e.getAttribute('tabindex')!=='-1')};
   const info=e=>{const r=e.getBoundingClientRect();
     return {tag:e.tagName,role:(e.getAttribute&&e.getAttribute('role'))||'',
       aria:(e.getAttribute&&e.getAttribute('aria-label'))||'',title:e.title||'',
       placeholder:e.placeholder||'',text:(e.innerText||'').trim().slice(0,80),
       editable:!!(e.isContentEditable||e.tagName==='INPUT'||e.tagName==='TEXTAREA'),
       contentEditable:!!e.isContentEditable,
       value:(e.value!=null?e.value:(e.innerText||'')).slice(0,200),
       rect:{x:r.x,y:r.y,width:r.width,height:r.height},
       inShadow:!!(e.getRootNode&&e.getRootNode()!==document)}};
   const find=()=>{
     if(arg.selector){
       let e=document.querySelector(arg.selector);if(e&&vis(e))return e;
       for(const el of all()){if(el.shadowRoot){try{e=el.shadowRoot.querySelector(arg.selector)}catch{}
         if(e&&vis(e))return e}}
       return e&&vis(e)?e:null}
     const els=all().filter(e=>vis(e)&&interactive(e));
     const q=(arg.text||arg.label||arg.aria||'').trim();if(!q)return null;
     const scored=els.map(e=>{const l=label(e);let s=-1;
       if(l===q)s=100;else if(l.startsWith(q))s=80;else if(l.includes(q))s=60;
       if(arg.role&&e.getAttribute&&e.getAttribute('role')===arg.role)s+=15;
       if(e.tagName==='BUTTON'||(e.getAttribute&&e.getAttribute('role')==='button'))s+=5;
       return {e,s}}).filter(x=>x.s>=0).sort((a,b)=>b.s-a.s);
     return scored.length?scored[0].e:null};
   if(${JSON.stringify(kind)}==='state'){
     const els=all().filter(e=>vis(e)&&interactive(e));
     const items=els.slice(0,80).map(info);
     return {url:location.href,title:document.title,
       text:document.body?document.body.innerText.slice(0,2000):'',
       buttons:items.filter(i=>i.text).map(i=>i.text.slice(0,60)).slice(0,40),
       inputs:items.filter(i=>i.editable).slice(0,20),
       elements:items};
   }
   const el=find();
   if(!el)return {ok:false,error:'element not found (closed shadow DOM 够不到时用 coordinateClick 坐标点击兜底)'};
   el.scrollIntoView({block:'center',inline:'center'});
   if(${JSON.stringify(kind)}==='locate'||${JSON.stringify(kind)}==='read')
     return {ok:true,...info(el)};
   return {ok:false}})()`
}

// ---- AI 鼠标指针可视化层:只显示,不参与输入;跟随真实输入坐标 ----
const CURSOR_JS=`(()=>{if(document.getElementById('__ai_cursor'))return;
 const d=document.createElement('div');d.id='__ai_cursor';
 d.style.cssText='position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;'+
  'opacity:0;transition:opacity .35s ease;will-change:transform;filter:drop-shadow(0 2px 6px rgba(5,104,221,.55))';
 d.innerHTML='<svg width="30" height="34" viewBox="0 0 30 34">'+
  '<path d="M6 3 L24 17 L15.5 19.5 L19 28 L14.5 30 L11 21.5 L6 26 Z" '+
  'fill="#0568dd" stroke="#fff" stroke-width="2.2" stroke-linejoin="round"/></svg>'+
  '<div id="__ai_ripple" style="position:absolute;left:-4px;top:-4px;width:14px;height:14px;'+
  'border:2.5px solid rgba(5,104,221,.85);border-radius:50%;opacity:0"></div>';
 (document.body||document.documentElement).appendChild(d);
 window.__aiCursor=(x,y,click)=>{
   d.style.opacity='1';d.style.transform='translate('+(x-4)+'px,'+(y-3)+'px)';
   clearTimeout(window.__aiCursorT);
   window.__aiCursorT=setTimeout(()=>{d.style.opacity='0'},2600);
   if(click){const r=document.getElementById('__ai_ripple');
     r.animate([{transform:'scale(.4)',opacity:.95},{transform:'scale(2.6)',opacity:0}],
       {duration:520,easing:'cubic-bezier(.2,.8,.3,1)'});
     d.animate([{scale:'1'},{scale:'.82'},{scale:'1'}],{duration:240,easing:'ease-out'})}};
})()`
async function showCursor(wc,x,y,click){
  try{await wc.executeJavaScript(CURSOR_JS+
    `;window.__aiCursor&&window.__aiCursor(${Math.round(x)},${Math.round(y)},${click?'true':'false'})`)}catch{}
}

// ---- 真实输入通道:CDP Input.dispatch*(isTrusted,不激活宿主窗口)----
// sendInputEvent 会把 AI 窗口激活置顶、夺走主窗口聊天输入焦点(实测),故不用。
async function cdp(wc,method,params){
  const dbg=wc.debugger
  if(!dbg.isAttached())dbg.attach('1.3')
  return dbg.sendCommand(method,params)
}
const MOD_BITS={alt:1,control:2,ctrl:2,meta:4,command:4,shift:8}
const modBits=mods=>(mods||[]).reduce((a,m)=>a|(MOD_BITS[String(m).toLowerCase()]||0),0)
async function mouseEvent(wc,type,x,y,extra={}){
  await cdp(wc,'Input.dispatchMouseEvent',{type,x:Math.round(x),y:Math.round(y),...extra})
}
const KEYMAP={Return:{key:'Enter',code:'Enter',vk:13},Enter:{key:'Enter',code:'Enter',vk:13},
 Tab:{key:'Tab',code:'Tab',vk:9},Backspace:{key:'Backspace',code:'Backspace',vk:8},
 Escape:{key:'Escape',code:'Escape',vk:27},Delete:{key:'Delete',code:'Delete',vk:46},
 Space:{key:' ',code:'Space',vk:32},Home:{key:'Home',code:'Home',vk:36},End:{key:'End',code:'End',vk:35},
 PageUp:{key:'PageUp',code:'PageUp',vk:33},PageDown:{key:'PageDown',code:'PageDown',vk:34},
 ArrowLeft:{key:'ArrowLeft',code:'ArrowLeft',vk:37},ArrowUp:{key:'ArrowUp',code:'ArrowUp',vk:38},
 ArrowRight:{key:'ArrowRight',code:'ArrowRight',vk:39},ArrowDown:{key:'ArrowDown',code:'ArrowDown',vk:40}}
function keyParams(key,modifiers){
  let k=KEYMAP[key]
  if(!k&&/^[a-zA-Z]$/.test(key))k={key:key.toLowerCase(),code:'Key'+key.toUpperCase(),vk:key.toUpperCase().charCodeAt(0)}
  if(!k&&/^[0-9]$/.test(key))k={key,code:'Digit'+key,vk:key.charCodeAt(0)}
  if(!k&&/^F([1-9]|1[0-2])$/.test(key))k={key,code:key,vk:111+Number(key.slice(1))}
  if(!k)k={key,code:key,vk:0}
  return {key:k.key,code:k.code,windowsVirtualKeyCode:k.vk,nativeVirtualKeyCode:k.vk,modifiers:modBits(modifiers)}
}
// ---- 真实输入:鼠标 ----
let lastMouse={x:120,y:120}
async function mouseMoveTo(wc,x,y,human){
  if(!human){await mouseEvent(wc,'mouseMoved',x,y);showCursor(wc,x,y,false);lastMouse={x,y};return}
  const sx=lastMouse.x,sy=lastMouse.y
  const dist=Math.hypot(x-sx,y-sy),steps=Math.max(6,Math.min(28,Math.round(dist/28)))
  const cx=(sx+x)/2+rand(-dist*0.12,dist*0.12),cy=(sy+y)/2+rand(-dist*0.12,dist*0.12)
  for(let i=1;i<=steps;i++){
    const t=i/steps,e=t<0.5?2*t*t:1-Math.pow(-2*t+2,2)/2
    const px=(1-e)*(1-e)*sx+2*(1-e)*e*cx+e*e*x+rand(-1.2,1.2)
    const py=(1-e)*(1-e)*sy+2*(1-e)*e*cy+e*e*y+rand(-1.2,1.2)
    await mouseEvent(wc,'mouseMoved',px,py)
    if(i%3===0||i===steps)showCursor(wc,px,py,false)
    await sleep(rand(8,26))
  }
  lastMouse={x,y}
}
async function realClick(wc,x,y,human){
  await mouseMoveTo(wc,x,y,human)
  if(human)await sleep(rand(160,480)) // 悬停停顿
  showCursor(wc,x,y,true)
  await mouseEvent(wc,'mousePressed',x,y,{button:'left',clickCount:1})
  await sleep(human?rand(50,130):20)
  await mouseEvent(wc,'mouseReleased',x,y,{button:'left',clickCount:1})
}
function clickPoint(rect,human){
  // 元素内随机偏移,不点正中心;小元素收窄范围防点偏
  const fx=human?rand(0.32,0.68):0.5,fy=human?rand(0.35,0.65):0.5
  return {x:rect.x+rect.width*fx,y:rect.y+rect.height*fy}
}
// ---- 真实输入:键盘 ----
async function pressKey(wc,key,modifiers){
  const p=keyParams(key,modifiers)
  await cdp(wc,'Input.dispatchKeyEvent',{type:'keyDown',...p});await sleep(rand(30,80))
  await cdp(wc,'Input.dispatchKeyEvent',{type:'keyUp',...p})
}
async function typeText(wc,text,human){
  // 真实键盘逐字输入:char 事件逐字进页面,中文同样逐字插入
  let sincePause=0
  for(const ch of String(text)){
    if(ch==='\n'){await pressKey(wc,'Return')}
    else if(ch==='\t'){await pressKey(wc,'Tab')}
    else{
      await cdp(wc,'Input.dispatchKeyEvent',{type:'char',text:ch,unmodifiedText:ch,key:ch})
    }
    sincePause++
    if(human){
      let d=rand(45,150)
      if('，。！？、；：,.!?;:'.includes(ch))d+=rand(120,380)
      if(sincePause>rand(18,42)){d+=rand(300,800);sincePause=0} // 偶尔停顿,长文分段
      await sleep(d)
    }
  }
}
async function pasteText(wc,text){
  // 真实粘贴:写剪贴板后 Ctrl+V,事后恢复用户原剪贴板
  let clipboard
  try{clipboard=require('electron').clipboard}catch{}
  if(!clipboard)throw Error('clipboard unavailable')
  const prev=clipboard.readText()
  clipboard.writeText(String(text))
  try{await pressKey(wc,'V',['control']);await sleep(250)}
  finally{if(prev)clipboard.writeText(prev);else clipboard.clear()}
}
async function humanScroll(wc,dy,human){
  const total=dy||600,seg=human?Math.max(3,Math.round(Math.abs(total)/180)):1
  for(let i=0;i<seg;i++){
    await mouseEvent(wc,'mouseWheel',lastMouse.x,lastMouse.y,
      {deltaY:Math.round(total/seg*rand(0.8,1.2))})
    if(human)await sleep(rand(90,260))
  }
}
async function uploadFiles(wc,selector,files){
  const dbg=wc.debugger
  if(!dbg.isAttached())dbg.attach('1.3')
  try{
    const {root}=await dbg.sendCommand('DOM.getDocument',{depth:1})
    let nodeId=0
    if(selector){
      ;({nodeId}=await dbg.sendCommand('DOM.querySelector',{nodeId:root.nodeId,selector}))
    }else{
      const r=await dbg.sendCommand('DOM.querySelectorAll',{nodeId:root.nodeId,selector:'input[type=file]'})
      nodeId=r.nodeIds[0]||0
    }
    if(!nodeId)throw Error('file input not found')
    await dbg.sendCommand('DOM.setFileInputFiles',{nodeId,files})
    return {ok:true,files:files.map(f=>path.basename(f))}
  }finally{try{dbg.detach()}catch{}}
}
const SEND_RE=/^(发送|发布|发表|立即发布|确认发布|post|send|publish|tweet)$/i
// 命令执行器:本机回环接口与内置中继通道共用同一套规则
function createExecutor({home,getMember,openEntry,resolveTab,listTabs,log,prepareAutomation,finishAutomation,isPaused,setMode,startSession,endSession}){
  let lastActionAt=0
  return async function execute(d,scope){
    try{
      if(scope?.type==='member'&&(d.member==null||String(d.member).trim()===''))
        d={...d,member:scope.member}
      const m=getMember(d.member)
      if(!m)throw Error('member not found')
      if(scope?.type==='member'&&m.code!==scope.member)
        return {ok:false,code:403,error:'forbidden: this token can only operate member '+scope.member}
      const action=d.action
      const human=d.human!==false // 拟人化/真实输入默认开启
      if(action==='publish')return {ok:false,blocked:true,reason:'默认停在发布前,等 yo 确认,不自动发布'}
      if(action==='tabs')return {ok:true,tabs:listTabs(m)}
      // 操作间隔随机化,避免机械规律连点
      if(human&&lastActionAt&&!['state','screenshot','tabs'].includes(action)){
        const gap=Date.now()-lastActionAt
        if(gap<450)await sleep(rand(350,1100)-Math.min(gap,350))
      }
      let target=null
      if(action==='open'||action==='newTab'){
        target=openEntry(m,d.url,{newWindow:!!d.newWindow,mode:d.mode||d.windowMode})
        if(!target)throw Error('open failed')
        await waitLoad(target.tab.view.webContents)
        if(human)await sleep(rand(900,2200)) // 加载后停留阅读
      }else{
        target=resolveTab(m,d)
        if(!target){
          if(d.tabId)throw Error('tab not found')
          target=openEntry(m,action==='goto'?d.url:undefined,{mode:d.mode||d.windowMode})
          if(!target)throw Error('open failed')
          await waitLoad(target.tab.view.webContents)
          if(human)await sleep(rand(900,2200))
        }
      }
      const {entry,tab}=target
      const wc=tab.view.webContents
      // 焦点规则:自动化不抢焦点、不拉回前台、最小化保持最小化继续操作
      if(action!=='closeTab'&&entry.activateTab)entry.activateTab(tab.id,false)
      const meta0=()=>({tabId:tab.id,member:m.code,mode:entry.mode||'front',
        paused:!!(isPaused&&isPaused(entry)),
        windowMinimized:!!(entry.win&&!entry.win.isDestroyed()&&entry.win.isMinimized()),
        url:wc.isDestroyed()?'':wc.getURL(),title:wc.isDestroyed()?'':wc.getTitle()})
      if(action==='sessionStart'||action==='begin'){if(startSession)startSession(entry);return {ok:true,action,session:true,...meta0()}}
      if(action==='sessionEnd'||action==='done'||action==='stop'){if(endSession)endSession(entry);return {ok:true,action,session:false,...meta0()}}
      if(action==='setMode'||action==='windowMode'){
        const mode=d.mode||d.windowMode||d.value
        const ok=setMode?setMode(entry,mode):false
        return {ok,action,...meta0()}
      }
      const READONLY=['state','screenshot','tabs','stopBeforePublish','activateTab']
      if(isPaused&&isPaused(entry)&&!READONLY.includes(action)){
        log({member:m.code,action,tabId:tab.id,ok:false,paused:true})
        return {ok:false,paused:true,blocked:true,
          reason:'yo 已接管,AI 操作暂停中;指令未执行,等交还后再继续',...meta0()}
      }
      if(prepareAutomation)prepareAutomation(entry,tab,d)
      try{
      const meta=meta0
      const locate=async arg=>{
        const r=await wc.executeJavaScript(pageScript('locate',arg))
        if(r.ok)await sleep(180) // scrollIntoView 后等布局稳定再算坐标
        const r2=r.ok?await wc.executeJavaScript(pageScript('locate',arg)):r
        return r2
      }
      let result
      if(action==='open'||action==='newTab')result={ok:true,...meta()}
      else if(action==='goto'){entry.navigateTab(tab,d.url,false);await waitLoad(wc);
        if(human)await sleep(rand(900,2200));result={ok:true,...meta()}}
      else if(action==='activateTab')result={ok:true,...meta()}
      else if(action==='closeTab'){const closed=entry.closeTab(tab.id);result={ok:closed,closedTabId:tab.id}}
      else if(action==='click'){
        const loc=await locate(d)
        if(!loc.ok)result={...loc,...meta()}
        else{
          const label=(loc.text||loc.aria||loc.title||'').trim()
          if(SEND_RE.test(label)&&!d.allowSend)
            result={ok:false,blocked:true,reason:'发送/发布按钮默认拦截,停在发送前等确认;明确授权时传 allowSend:true',label,...meta()}
          else{
            const p=clickPoint(loc.rect,human)
            await realClick(wc,p.x,p.y,human)
            await sleep(human?rand(500,1100):400)
            result={ok:true,tag:loc.tag,text:label.slice(0,60),inShadow:loc.inShadow,clickedAt:{x:Math.round(p.x),y:Math.round(p.y)},...meta()}
          }
        }
      }
      else if(action==='coordinateClick'){
        const x=+d.x,y=+d.y
        if(!isFinite(x)||!isFinite(y))throw Error('coordinateClick needs x,y')
        await realClick(wc,x,y,human);await sleep(human?rand(500,1100):400)
        result={ok:true,clickedAt:{x,y},...meta()}
      }
      else if(action==='fill'||action==='type'){
        const value=String(d.value??d.text??'')
        const loc=await locate(d)
        if(!loc.ok)result={...loc,...meta()}
        else if(!loc.editable)result={ok:false,error:'element is not editable: '+loc.tag,...meta()}
        else{
          const p=clickPoint(loc.rect,human)
          await realClick(wc,p.x,p.y,human) // 真实点击聚焦
          await sleep(human?rand(220,520):120)
          if(action==='fill'&&loc.value){ // 清空已有内容:全选+退格,真实按键
            await pressKey(wc,'A',['control']);await sleep(rand(80,200))
            await pressKey(wc,'Backspace');await sleep(rand(120,320))
          }
          if(d.mode==='paste')await pasteText(wc,value)
          else await typeText(wc,value,human)
          await sleep(human?rand(300,700):200)
          const after=await wc.executeJavaScript(pageScript('read',d))
          const got=after.ok?String(after.value||''):''
          const ok=action==='type'?got.includes(value.slice(0,40)):got.trim()===value.trim()||got.includes(value.trim().slice(0,60))
          result={ok,value:got.slice(0,200),inShadow:loc.inShadow,
            ...(ok?{}:{error:'输入后校验未通过,内容未完整进入输入框'}),...meta()}
        }
      }
      else if(action==='keyboard'||action==='key'){
        const keys=Array.isArray(d.keys)?d.keys:[d.key].filter(Boolean)
        if(!keys.length)throw Error('keyboard needs key or keys')
        for(const k of keys){
          const parts=String(k).split('+')
          const mods=parts.slice(0,-1).map(s=>s.toLowerCase()==='ctrl'?'control':s.toLowerCase())
          await pressKey(wc,parts[parts.length-1],mods)
          if(human)await sleep(rand(120,340))
        }
        result={ok:true,keys,...meta()}
      }
      else if(action==='scroll'){
        await humanScroll(wc,+d.deltaY||600,human)
        await sleep(human?rand(400,900):200)
        result={ok:true,...meta()}
      }
      else if(action==='state')result={...await wc.executeJavaScript(pageScript('state',{})),tabId:tab.id,member:m.code}
      else if(action==='upload'){
        const files=(d.files||[]).map(f=>{
          const real=insideWhitelist(String(f),m.fileWhitelist)
          if(!real)throw Error('file outside whitelist: '+path.basename(String(f)))
          return real
        })
        if(!files.length)throw Error('no files')
        result={...await uploadFiles(wc,d.selector,files),...meta()};await sleep(800)
      }
      else if(action==='screenshot'){
        const img=await wc.capturePage()
        const dir=path.join(home,'automation-shots');fs.mkdirSync(dir,{recursive:true})
        const file=path.join(dir,Date.now()+'.png');fs.writeFileSync(file,img.toPNG())
        result={ok:true,file,...meta()}
      }
      else if(action==='stopBeforePublish'){
        result={ok:true,stopped:true,state:await wc.executeJavaScript(pageScript('state',{})),...meta()}
      }
      else throw Error('unknown action')
      lastActionAt=Date.now()
      log({member:m.code,action,tabId:tab.id,url:wc.isDestroyed()?'':wc.getURL(),ok:result?.ok!==false})
      return result
      }finally{if(finishAutomation)finishAutomation(entry)}
    }catch(e){
      log({member:d.member,action:d.action,ok:false,error:String(e.message||e)})
      return {ok:false,error:String(e.message||e)}
    }
  }
}
function startAutomation(deps){
  const execute=createExecutor(deps)
  const token=crypto.randomBytes(24).toString('hex')
  const server=http.createServer((req,res)=>{
    const reply=(code,obj)=>{res.writeHead(code,{'content-type':'application/json'});res.end(JSON.stringify(obj))}
    if(req.method!=='POST'||req.url!=='/command')return reply(404,{error:'not found'})
    if(req.headers['x-automation-token']!==token)return reply(403,{error:'forbidden'})
    let body=''
    req.on('data',c=>{body+=c;if(body.length>1e6)req.destroy()})
    req.on('end',async()=>{
      let d
      try{d=JSON.parse(body)}catch{return reply(400,{error:'bad json'})}
      reply(200,await execute(d))
    })
  })
  server.listen(0,'127.0.0.1',()=>{
    const info={port:server.address().port,token,pid:process.pid}
    fs.writeFileSync(path.join(deps.home,'automation.json'),JSON.stringify(info),{mode:0o600})
  })
  return {server,execute}
}
module.exports={startAutomation,createExecutor,insideWhitelist}
