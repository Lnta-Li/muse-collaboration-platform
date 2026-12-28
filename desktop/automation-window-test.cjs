'use strict'
// 纯逻辑回归测试(无 Electron):窗口策略 + 自动化契约层
// 运行: node desktop/automation-window-test.cjs
const assert=require('node:assert/strict')
const core=require('./automation-core.cjs')
const policy=require('./window-policy.cjs')
let n=0;const ok=(name,fn)=>{fn();n++;console.log('PASS',name)}

// ---- 窗口状态机 ----
ok('agent background never un-minimizes user window',()=>{
  const d=policy.decidePresent({minimized:true,visible:false},{who:'agent',present:'background'})
  assert.equal(d.action,'none');assert.equal(d.restore,false);assert.equal(d.focus,false)})
ok('agent new window shows inactive, no focus steal',()=>{
  const d=policy.decidePresent({minimized:false,visible:false},{who:'agent',present:'inactive',isNew:true})
  assert.equal(d.action,'inactive');assert.equal(d.focus,false)})
ok('agent explicit present foreground restores+focus+briefTop',()=>{
  const d=policy.decidePresent({minimized:true,visible:false},{who:'agent',present:'foreground'})
  assert.equal(d.action,'foreground');assert.equal(d.restore,true);assert.equal(d.focus,true);assert.equal(d.briefTop,true)})
ok('user intent always foreground',()=>{
  const d=policy.decidePresent({minimized:true},{who:'user'})
  assert.equal(d.action,'foreground');assert.equal(d.restore,true)})
ok('agent mode change deferred while user minimized',()=>{
  assert.equal(policy.decideModeChange({minimized:true},{manual:false}).defer,true)
  assert.equal(policy.decideModeChange({minimized:true},{manual:true}).apply,true)
  assert.equal(policy.decideModeChange({minimized:false},{manual:false}).apply,true)})
ok('taskbar: business windows never skipTaskbar / always focusable+minimizable',()=>{
  for(const o of [policy.browserWindowOptions('ai'),policy.browserWindowOptions('user'),policy.floatWindowOptions()]){
    assert.equal(o.skipTaskbar,false);assert.equal(o.focusable,true);assert.equal(o.minimizable,true)}
  assert.equal(policy.APP_USER_MODEL_ID,'com.muse.collaboration-workbench')})

// ---- 静音:创建默认 + 用户主权(标签级) ----
ok('mute: agent-created window/tab and popup tab default muted at creation',()=>{
  assert.equal(policy.initialMuteState({origin:'agent',mode:'front'}).muted,true)
  assert.equal(policy.initialMuteState({origin:'popup',mode:'front'}).muted,true)
  assert.equal(policy.initialMuteState({origin:'agent',mode:'float'}).muted,true)})
ok('mute: user-created tab defaults audible (float creation keeps float default)',()=>{
  assert.equal(policy.initialMuteState({origin:'user',mode:'front'}).muted,false)
  assert.equal(policy.initialMuteState({origin:'user',mode:'float'}).muted,true)})
ok('mute: user unmute is sovereign - agent ops/session/mode/reuse never re-mute',()=>{
  let s=policy.initialMuteState({origin:'agent',mode:'front'})
  s=policy.userToggleMuteState(s) // 用户菜单「开启声音」
  assert.equal(s.muted,false);assert.equal(s.userDecided,true)
  // 普通操作/startSession/sessionEnd/切模式/接管/复用已有标签都走 preserve
  for(let i=0;i<5;i++)s=policy.preserveMuteState(s)
  assert.equal(s.muted,false);assert.equal(s.userDecided,true)})
ok('mute: agent operating existing user tab never changes its volume',()=>{
  const audible=policy.initialMuteState({origin:'user',mode:'front'})
  assert.equal(policy.preserveMuteState(audible).muted,false)
  const userMuted=policy.userToggleMuteState(audible)
  assert.equal(policy.preserveMuteState(userMuted).muted,true)})
ok('mute: new agent tab muted without affecting sibling tab user decision',()=>{
  let oldTab=policy.userToggleMuteState(policy.initialMuteState({origin:'agent',mode:'front'}))
  const newTab=policy.initialMuteState({origin:'agent',mode:'front'})
  assert.equal(newTab.muted,true);assert.equal(oldTab.muted,false)})
ok('mute: detach inherits current tab decision, user toggle flips only that tab',()=>{
  let s=policy.userToggleMuteState(policy.initialMuteState({origin:'agent',mode:'front'}))
  assert.equal(policy.inheritMuteState(s).muted,false)
  s=policy.userToggleMuteState(s);assert.equal(s.muted,true)
  assert.equal(policy.inheritMuteState(s).muted,true)})

// ---- scroll 参数 ----
ok('scroll standard params',()=>{
  assert.deepEqual(core.parseScroll({deltaY:600}).deltaY,600)
  assert.equal(core.parseScroll({direction:'up',amount:300}).deltaY,-300)
  assert.equal(core.parseScroll({direction:'down',pages:2,_viewportHeight:800}).deltaY,1600)
  assert.equal(core.parseScroll({x:0,y:1200}).mode,'absolute')
  assert.equal(core.parseScroll({}).deltaY,600) // 旧无参兼容
  assert.equal(core.parseScroll({selector:'.feed',deltaY:800}).selector,'.feed')})
ok('scroll invalid params return expected format',()=>{
  for(const bad of [{deltaY:'abc'},{direction:'sideways'},{amount:-5,direction:'down'},{behavior:'wild'}]){
    try{core.parseScroll(bad);assert.fail('should throw')}catch(e){
      assert.equal(e.code,'invalid_params');assert.ok(e.expected.examples.length)}}})

// ---- click exact / ambiguity ----
ok('click scoring exact vs fuzzy',()=>{
  assert.equal(core.scoreCandidate({text:'关注'},'关注',{exact:true}).score,100)
  assert.equal(core.scoreCandidate({text:'关注他'},'关注',{exact:true}),-1)
  assert.equal(core.scoreCandidate({text:'关注他'},'关注',{}).score,80)})
ok('click ambiguity reported, index resolves',()=>{
  const cands=[{index:0,score:105,text:'关注'},{index:1,score:105,text:'关注'}]
  assert.equal(core.pickCandidate(cands,{exact:true}).code,'ambiguous_match')
  assert.equal(core.pickCandidate(cands,{exact:true,index:1}).hit.index,1)
  assert.equal(core.pickCandidate(cands,{exact:true,first:true}).hit.index,0)
  const clear=[{index:0,score:105},{index:1,score:60}]
  assert.equal(core.pickCandidate(clear,{}).hit.index,0)})

// ---- 坐标换算 ----
ok('coordinate conversion to viewport CSS px',()=>{
  assert.deepEqual(core.toViewportPoint({x:320,y:240}).x,320)
  assert.equal(core.toViewportPoint({x:640,y:480,coordinateSpace:'screenshot',screenshotScale:2}).x,320)
  assert.equal(core.toViewportPoint({x:320,y:1240,coordinateSpace:'page'},{scrollY:1000}).y,240)
  assert.equal(core.toViewportPoint({x:0.5,y:0.5,coordinateSpace:'normalized'},{viewportWidth:1200,viewportHeight:800}).x,600)
  assert.throws(()=>core.toViewportPoint({x:'a',y:1}),/numeric/)
  assert.throws(()=>core.toViewportPoint({x:1,y:1,coordinateSpace:'screenshot'}),/screenshotScale/)})
ok('viewport meta carries conversion',()=>{
  const m=core.viewportMeta({width:1200,height:800,devicePixelRatio:2,scrollY:100})
  assert.equal(m.coordinateSystem,'viewport-css-px')
  assert.equal(m.screenshotScale,1.333) // 默认截图 maxWidth=1600 预估,与 screenshot 返回同义
  assert.equal(m.rawScreenshotScale,2)
  assert.equal(m.viewport.scrollY,100)})
ok('scroll conflicting params rejected, not silently swallowed',()=>{
  for(const bad of [{direction:'down',deltaY:100},{direction:'down',y:500},
    {amount:300},{pages:1},{direction:'down',amount:100,pages:1},
    {deltaY:100,y:500},{selector:'.feed',text:'评论区',deltaY:100}]){
    try{core.parseScroll(bad);assert.fail('should throw '+JSON.stringify(bad))}
    catch(e){assert.equal(e.code,'invalid_params');assert.ok(e.expected.examples.length)}}
  assert.equal(core.parseScroll({text:'评论区',deltaY:400}).text,'评论区')})
ok('timeout budget respects both timeoutMs and timeoutSec',()=>{
  assert.equal(core.timeoutBudget({timeoutMs:55000,timeoutSec:10},'click'),5000)
  assert.equal(core.timeoutBudget({timeoutMs:20000,timeoutSec:60},'click'),20000)})

// ---- type 占位 ----
ok('placeholder never blind-deletes first character',()=>{
  assert.deepEqual(core.cleanEditableValue('说点什么…','说点什么…').value,'')
  assert.equal(core.cleanEditableValue('说点什么…','说点什么…').placeholderOnly,true)
  assert.equal(core.cleanEditableValue('好内容','说点什么…').value,'好内容')
  assert.equal(core.cleanEditableValue('说','说点什么…').value,'说')})

// ---- 超时分层 ----
ok('timeout budget below relay 60s, clamped',()=>{
  assert.equal(core.timeoutBudget({},'click'),45000)
  assert.equal(core.timeoutBudget({},'open'),50000)
  assert.equal(core.timeoutBudget({timeoutMs:999999},'click'),55000)
  assert.equal(core.timeoutBudget({timeoutSec:60},'click'),55000)})
ok('help doc covers scroll/click/coordinate/screenshot',()=>{
  const h=core.helpDoc()
  assert.ok(h.actions.scroll.examples.length);assert.match(h.actions.click,/exact/)
  assert.match(h.actions.screenshot,/dataUrl/);assert.match(h.coordinateHelp,/CSS/)})

// ---- 提交键推断 / 发送确认 / 截图降级(实测三问题)----
ok('submit inference: icon-only send button near input scores, emoji alone does not qualify far',()=>{
  const send=core.scoreSubmitCandidate({text:'',aria:'',iconOnly:true,nearInput:true,rightOfInput:true})
  assert.ok(send.score>=70);assert.match(send.inferred,/icon-only/)
  const emoji=core.scoreSubmitCandidate({text:'',iconOnly:true,nearInput:true})
  assert.ok(emoji.score<send.score)
  const labelled=core.scoreSubmitCandidate({text:'发送',nearInput:true})
  assert.ok(labelled.score>=100)
  const disabled=core.scoreSubmitCandidate({text:'发送',nearInput:true,disabled:true})
  assert.ok(disabled.score<labelled.score);assert.match(disabled.inferred,/disabled/)
  const plain=core.scoreSubmitCandidate({text:'关注'})
  assert.ok(plain.score<45)})
ok('send confirmation judged from signals, unconfirmed warns against blind retry',()=>{
  assert.equal(core.judgeSendConfirmation({inputValue:'你好'},{inputValue:''}).confirmed,true)
  assert.ok(core.judgeSendConfirmation({inputValue:'你好'},{inputValue:''}).signals.includes('input-cleared'))
  assert.equal(core.judgeSendConfirmation({inputValue:'你好',buttonDisabled:false},
    {inputValue:'你好',buttonDisabled:true}).confirmed,true)
  assert.equal(core.judgeSendConfirmation({toastTexts:[]},{toastTexts:['评论成功']}).confirmed,true)
  assert.equal(core.judgeSendConfirmation({textOccurrences:1},{textOccurrences:2}).confirmed,true)
  const un=core.judgeSendConfirmation({inputValue:'你好'},{inputValue:'你好'})
  assert.equal(un.confirmed,false);assert.match(un.warning,/do NOT retry blindly/)})
ok('screenshot plan degrades region/format with short per-attempt timeouts',()=>{
  const plan=core.screenshotPlan({},{width:2560,height:1440})
  assert.equal(plan.length,3);assert.equal(plan[0].degraded,false);assert.equal(plan[0].timeoutMs,12000)
  assert.equal(plan[1].degraded,true);assert.equal(plan[1].format,'jpeg')
  assert.deepEqual(plan[1].clip,{x:0,y:0,width:1280,height:800})
  assert.ok(plan[2].clip.width<plan[1].clip.width)
  assert.ok(plan.reduce((a,x)=>a+x.timeoutMs,0)<30000) // 总捕获预算显著小于中继 60s
  assert.equal(core.timeoutBudget({},'screenshot'),30000)
  const capped=core.screenshotPlan({captureTimeoutMs:300},{width:1200,height:800})
  assert.ok(capped.every(x=>x.timeoutMs<=300))
  const clipped=core.screenshotPlan({clip:{x:10,y:20,width:1000,height:600}},{width:1200,height:800})
  assert.equal(clipped[1].clip.width,1000);assert.ok(clipped[2].clip.width<1000)})
ok('viewportMeta rawScale does not double-count zoom',()=>{
  // 悬浮缩放 zoom=0.4 时 devicePixelRatio 本身≈0.4,rawScale 应为 0.4 而非 0.16
  const m=core.viewportMeta({width:1280,height:930,devicePixelRatio:0.4,zoomFactor:0.4})
  assert.equal(m.rawScreenshotScale,0.4);assert.equal(m.screenshotScale,0.4)})

// ---- pageScript 假 DOM:嵌套 open shadow 评论框 + 图标发送键 ----
ok('pageScript penetrates nested shadow past 6000 hosts, editor not occluded',()=>{
  const {pageScript}=require('./automation.cjs')
  const vm=require('node:vm')
  class El{
    constructor(tag,attrs={},rect={x:0,y:0,width:100,height:40}){
      this.tagName=tag.toUpperCase();this.attrs=attrs;this.children=[];this.parentElement=null
      this._rect=rect;this.shadowRoot=null;this._text=attrs._text||''
      this.isContentEditable='contenteditable'in attrs&&attrs.contenteditable!=='false'
      this.disabled=!!attrs.disabled;this.title=attrs.title||'';this.placeholder=attrs.placeholder||''
      this.value=attrs.value||'';this.className=attrs.class||'';this.id=attrs.id||''}
    get textContent(){return this._text+this.children.map(c=>c.textContent).join('')}
    getAttribute(k){return k in this.attrs?String(this.attrs[k]):null}
    getBoundingClientRect(){const r=this._rect;return {...r,left:r.x,top:r.y,right:r.x+r.width,bottom:r.y+r.height}}
    append(c){c.parentElement=this;this.children.push(c);return c}
    getRootNode(){let cur=this;while(cur.parentElement)cur=cur.parentElement;return cur._root||documentStub}
    querySelectorAll(sel){const out=[];const walk=e=>{for(const c of e.children){if(matchSel(c,sel))out.push(c);walk(c)}};walk(this);return out}
    querySelector(sel){return this.querySelectorAll(sel)[0]||null}
    contains(e){let cur=e;while(cur){if(cur===this)return true;cur=cur.parentElement}return false}
    scrollIntoView(){}}
  function matchSimple(e,sel){
    sel=sel.trim()
    const notM=sel.match(/:not\(\[([^\]=]+)="([^"]*)"\]\)/)
    if(notM){if(e.getAttribute(notM[1])===notM[2])return false;sel=sel.replace(notM[0],'')}
    if(sel==='*')return true
    const m=sel.match(/^([a-zA-Z][\w-]*)?((?:\[[^\]]+\])*)$/);if(!m)return false
    if(m[1]&&e.tagName!==m[1].toUpperCase())return false
    for(const am of (m[2]||'').matchAll(/\[([^\]=*]+)(?:([*]?=)"([^"]*)")?\]/g)){
      const v=e.getAttribute(am[1]);if(v==null)return false
      if(am[3]!=null){if(am[2]==='*='?!v.includes(am[3]):v!==am[3])return false}}
    return true}
  const matchSel=(e,sel)=>sel.split(',').some(part=>matchSimple(e,part))
  class Root{
    constructor(host){this.host=host;this.children=[];this.activeElement=null}
    append(c){c.parentElement=null;c._root=this;this.children.push(c);return c}
    querySelectorAll(sel){const out=[];const walk=e=>{if(matchSel(e,sel))out.push(e);for(const c of e.children)walk(c)}
      for(const c of this.children)walk(c);return out}
    elementFromPoint(){return this._hit||null}}
  const body=new El('body',{},{x:0,y:0,width:1280,height:800})
  const documentStub={body,documentElement:body,title:'t',activeElement:body,
    querySelectorAll:sel=>body.querySelectorAll(sel),
    elementFromPoint:()=>host, // 顶层只能看到 shadow 宿主
    createTreeWalker:()=>({nextNode:()=>null})}
  body._root=documentStub
  for(let i=0;i<6500;i++)body.append(new El('div',{},{x:0,y:0,width:10,height:10}))
  const host=body.append(new El('bili-comments',{},{x:100,y:500,width:600,height:200}))
  const sr1=new Root(host);host.shadowRoot=sr1
  const innerHost=new El('bili-comment-box',{},{x:100,y:500,width:600,height:120});sr1.append(innerHost)
  const sr2=new Root(innerHost);innerHost.shadowRoot=sr2
  const editor=new El('div',{contenteditable:'plaintext-only','data-placeholder':'发一条友善的评论'},
    {x:120,y:520,width:400,height:60});sr2.append(editor);sr2._hit=editor;sr1._hit=innerHost
  const sandbox={document:documentStub,innerWidth:1280,innerHeight:800,scrollX:0,scrollY:0,
    location:{href:'https://example.com/'},getComputedStyle:()=>({visibility:'visible',display:'block',opacity:'1'}),
    NodeFilter:{SHOW_TEXT:4}}
  sandbox.window=sandbox
  const r=vm.runInNewContext(pageScript('locate',{text:'发一条友善的评论',scrollIntoView:false}),sandbox)
  assert.equal(r.ok,true,JSON.stringify(r))
  assert.equal(r.inShadow,true);assert.equal(r.editable,true);assert.equal(r.occluded,false)
  assert.equal(r.placeholder,'发一条友善的评论')
  // 图标发送键:输入框同容器,表情键在左、发送键在右(均无文字)
  const box=body.append(new El('div',{},{x:100,y:650,width:600,height:80}))
  const ta=box.append(new El('textarea',{placeholder:'说点什么',value:'你好'},{x:110,y:660,width:400,height:50}))
  const emoji=box.append(new El('button',{},{x:520,y:670,width:36,height:36}))
  emoji.append(new El('svg',{},{x:524,y:674,width:28,height:28}))
  const send=box.append(new El('button',{class:'send-btn'},{x:640,y:670,width:36,height:36}))
  send.append(new El('svg',{},{x:644,y:674,width:28,height:28}))
  documentStub.activeElement=ta
  const r2=vm.runInNewContext(pageScript('locate',{intent:'submit',nearText:'说点什么',scrollIntoView:false}),sandbox)
  assert.equal(r2.ok,true,JSON.stringify(r2))
  assert.equal(r2.rect.x,640) // 命中最右图标键,不是表情键
  assert.match(r2.inferred,/icon-only/);assert.ok(r2.candidates.length>=2)
  const snap=vm.runInNewContext(pageScript('sendSnapshot',{nearText:'说点什么',needle:'你好'}),sandbox)
  assert.equal(snap.inputValue,'你好');assert.equal(snap.buttonPresent,true)})


// ---- 执行器集成(假 entry/tab,无 Electron) ----
async function executorTests(){
  const {createExecutor}=require('./automation.cjs')
  const fs=require('node:fs'),os=require('node:os'),path=require('node:path')
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'auto-test-'))
  const png1x1=Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6360000000020001e221bc330000000049454e44ae426082','hex')
  let pageState={mode:'ok',scrollY:0,cdp:[],typed:''}
  const wc={isLoading:()=>false,isDestroyed:()=>false,getURL:()=>'https://example.com/',getTitle:()=>'Example',
    getZoomFactor:()=>1,debugger:{isAttached:()=>true,sendCommand:async(method,params)=>{pageState.cdp.push({method,params});if(params&&params.type==='mouseReleased'&&pageState.armSend)pageState.sent=true;return {}}},
    capturePage:async clip=>{if(pageState.shotHang&&!clip){pageState.shotHang=false;return new Promise(()=>{})}
      return {getSize:()=>({width:clip?clip.width:1200,height:clip?clip.height:800}),resize(){return this},
      toPNG:()=>png1x1,toJPEG:()=>png1x1}},
    executeJavaScript:async script=>{
      const kind=(script.match(/const kind="(\w+)"/)||[])[1]
      if(kind==='state'||kind==='stateText'){
        if(pageState.mode==='structured-fail'&&kind==='state')throw Error('structured boom')
        if(pageState.mode==='all-fail')throw Error('page boom')
        return {url:'https://example.com/',title:'Example',text:'hello world',buttons:[],inputs:[],elements:[],
          viewport:{width:1200,height:800,devicePixelRatio:2,scrollX:0,scrollY:0},errors:[]}}
      if(kind==='viewport')return {url:'https://example.com/',title:'Example',
        viewport:{width:1200,height:800,devicePixelRatio:2,scrollX:0,scrollY:pageState.scrollY||0}}
      if(kind==='scrollInfo')return {viewport:{width:1200,height:800,devicePixelRatio:2,scrollX:0,scrollY:pageState.scrollY||0},target:null,found:true}
      if(kind==='scrollTo'){pageState.scrollY=(pageState.scrollY||0)+480;return {ok:true,found:true}}
      if(kind==='sendSnapshot')return {ok:true,anchorFound:true,
        inputValue:pageState.sent?'':'你好',buttonPresent:true,
        buttonDisabled:!!pageState.sent,toastTexts:[],textOccurrences:pageState.sent?2:1}
      if(kind==='locate'&&script.includes('"intent":"submit"'))
        return {ok:true,tag:'BUTTON',text:'',aria:'',role:'',editable:false,disabled:false,iconOnly:true,
          inferred:'icon-only-button+near-input-container+rightmost-icon',visible:true,occluded:false,
          rect:{x:640,y:670,width:36,height:36},inViewport:true,inShadow:false,score:97,matchedField:'submit-inference',
          candidates:[{index:0,score:97,tag:'BUTTON',inferred:'icon-only-button+near-input-container',
            rect:{x:640,y:670,width:36,height:36},inViewport:true,visible:true}]}
      if(kind==='locate')return {ok:true,tag:'TEXTAREA',text:'',aria:'',role:'',editable:true,
        placeholder:'说点什么…',value:'',rawValue:'',placeholderOnly:true,visible:true,occluded:false,
        rect:{x:100,y:100,width:300,height:80},inViewport:true,inShadow:false,score:100,matchedField:'placeholder',
        candidates:[{index:0,score:100,tag:'TEXTAREA',rect:{x:100,y:100,width:300,height:80},inViewport:true,visible:true}]}
      if(kind==='read')return {ok:true,value:pageState.typed||'',rawValue:pageState.typed||'',placeholder:'说点什么…'}
      return {ok:true}}
  }
  const tab={id:'tab1',view:{webContents:wc}}
  const entry={mode:'front',activeTabId:'tab1',win:{isDestroyed:()=>false,isMinimized:()=>true,isVisible:()=>false},
    activateTab:(id,focus)=>{entry._lastActivateFocus=focus},closeTab:()=>true,navigateTab:()=>true}
  const member={id:'m1',code:'B',fileWhitelist:[]}
  let openCalls=0
  const execute=createExecutor({home,getMember:()=>member,
    openEntry:()=>{openCalls++;return {entry,tab,isNew:true}},resolveTab:()=>({entry,tab}),
    listTabs:()=>[{tabId:'tab1',active:true}],log:()=>{},isPaused:()=>false})
  const help=await execute({action:'help'});assert.equal(help.ok,true);n++;console.log('PASS executor help without member/window')
  const bad=await execute({member:'B',action:'scroll',deltaY:'abc'})
  assert.equal(bad.ok,false);assert.equal(bad.code,'invalid_params');assert.ok(bad.expected.examples)
  n++;console.log('PASS executor scroll validation with expected format')
  const unknown=await execute({member:'B',action:'nope'})
  assert.equal(unknown.code,'invalid_params');n++;console.log('PASS executor unknown action lists contract')
  const st=await execute({member:'B',action:'state'})
  assert.equal(st.ok,true);assert.equal(st.degraded,false);assert.equal(st.viewport.width,1200)
  assert.equal(st.screenshotScale,1.333);assert.equal(st.rawScreenshotScale,2)
  assert.equal(entry._lastActivateFocus,false) // 不抢窗口焦点
  n++;console.log('PASS executor state + viewport + no focus steal')
  pageState.mode='structured-fail'
  const st2=await execute({member:'B',action:'state'})
  assert.equal(st2.degraded,true);assert.equal(st2.text,'hello world');assert.ok(st2.errors.length)
  n++;console.log('PASS executor state text fallback (X-style failure)')
  pageState.mode='all-fail'
  const st3=await execute({member:'B',action:'state'})
  assert.equal(st3.ok,true);assert.equal(st3.degraded,true);assert.equal(st3.url,'https://example.com/')
  n++;console.log('PASS executor state host fallback never hard-fails')
  pageState.mode='ok'
  const shot=await execute({member:'B',action:'screenshot'})
  assert.equal(shot.ok,true);assert.ok(shot.file);assert.equal(shot.path,shot.file)
  assert.match(shot.image.dataUrl,/^data:image\/png;base64,/);assert.equal(shot.screenshotScale,1)
  assert.equal(shot.dataUrl,undefined) // 只保留一份 dataUrl,不翻倍载荷
  assert.equal(shot.format,'png');assert.equal(shot.convertedFrom,null)
  n++;console.log('PASS executor screenshot returns image data + path compat')
  pageState.cdp.length=0
  const sc=await execute({member:'B',action:'scroll',direction:'down',amount:480,human:false})
  assert.equal(sc.ok,true);assert.equal(sc.scroll.deltaY,480);assert.ok(sc.scroll.steps>=2)
  const wheels=pageState.cdp.filter(c=>c.params&&c.params.type==='mouseWheel')
  assert.ok(wheels.length>=2);assert.equal(wheels.reduce((a,c)=>a+c.params.deltaY,0),480)
  assert.ok(wheels.every(c=>Math.abs(c.params.deltaY)<=240))
  n++;console.log('PASS executor scroll chunked with before/after')
  const helpMute=(await execute({action:'help'})).muted
  assert.match(helpMute,/新建.*默认静音/);assert.doesNotMatch(helpMute,/再次静音|重新静音/)
  n++;console.log('PASS executor help documents create-default mute, user sovereignty')
  // Agent 新建的标签默认静音;用户手动开启后,Agent 操作/sessionEnd/open 复用都不再静音
  tab.muteState=policy.initialMuteState({origin:'agent',mode:'front'})
  entry.isMuted=t=>!!(t||tab).muteState?.muted
  const stm=await execute({member:'B',action:'state'})
  assert.equal(stm.muted,true)
  tab.muteState=policy.userToggleMuteState(tab.muteState) // 用户「开启声音」
  const stU=await execute({member:'B',action:'state'})
  assert.equal(stU.muted,false)
  const end=await execute({member:'B',action:'sessionEnd'})
  assert.equal(end.muted,false) // 会话结束不改音量,更不再静音
  n++;console.log('PASS executor muted reflects tab state; user unmute survives agent ops')
  const beforeBad=openCalls
  for(const badCmd of [{member:'B',action:'keyboard'},{member:'B',action:'screenshot',format:'gif'},
    {member:'B',action:'goto',url:'ftp://x'},{member:'B',action:'activateTab'},
    {member:'B',action:'setMode',mode:'sideways'},{member:'B',action:'type',text:'说点什么'}]){
    const r=await execute(badCmd);assert.equal(r.ok,false,JSON.stringify(badCmd))
    assert.equal(r.code,'invalid_params');assert.ok(r.expected)}
  assert.equal(openCalls,beforeBad) // 坏参数不产生新窗口/标签
  n++;console.log('PASS executor bad params rejected before opening window')
  pageState.cdp.length=0
  const pv=await execute({member:'B',action:'type',text:'说点什么',value:'你好',preview:true,human:false})
  assert.equal(pv.ok,true);assert.equal(pv.preview,true)
  assert.equal(pageState.cdp.filter(c=>c.params&&c.params.type==='char').length,0) // preview 不真实输入
  n++;console.log('PASS executor fill/type preview does not type')
  const oob=await execute({member:'B',action:'coordinateClick',x:99999,y:10,human:false})
  assert.equal(oob.ok,false);assert.equal(oob.code,'invalid_params')
  const noScale=await execute({member:'B',action:'coordinateClick',x:100,y:100,coordinateSpace:'screenshot',human:false})
  assert.equal(noScale.ok,false);assert.match(noScale.error,/screenshotScale/)
  n++;console.log('PASS executor coordinate bounds + explicit screenshot scale')
  const open=await execute({member:'B',action:'open',url:'https://example.com/',human:false})
  assert.equal(open.ok,true);assert.equal(open.active,true);assert.equal(open.windowMinimized,true)
  n++;console.log('PASS executor open activates tab, reports minimized, does not un-minimize')

  // 截图全屏挂起 -> 降级区域 JPEG 成功,不干等
  pageState.shotHang=true
  const shot2=await execute({member:'B',action:'screenshot',captureTimeoutMs:300,timeoutMs:9000})
  assert.equal(shot2.ok,true,JSON.stringify(shot2).slice(0,300))
  assert.equal(shot2.degraded,true);assert.equal(shot2.format,'jpeg')
  assert.equal(shot2.attempts.length,2);assert.equal(shot2.attempts[0].ok,false)
  assert.ok(shot2.elapsedMs<9000)
  n++;console.log('PASS executor screenshot hangs -> degraded region retry')
  // 图标发送键 + 发送确认
  pageState.armSend=true;pageState.sent=false
  const blocked=await execute({member:'B',action:'click',intent:'submit',nearText:'说点什么',human:false})
  assert.equal(blocked.ok,false);assert.equal(blocked.code,'send_blocked') // 无 allowSend 仍拦截
  const sent=await execute({member:'B',action:'click',intent:'submit',nearText:'说点什么',
    allowSend:true,confirmSend:true,human:false})
  assert.equal(sent.ok,true,JSON.stringify(sent).slice(0,300))
  assert.equal(sent.confirmed,true);assert.ok(sent.sendConfirmation.signals.includes('input-cleared'))
  assert.match(sent.inferred,/icon-only/)
  n++;console.log('PASS executor submit icon click with send confirmation')
  pageState.armSend=false;pageState.sent=false
  const unconf=await execute({member:'B',action:'click',intent:'submit',nearText:'说点什么',
    allowSend:true,confirmSend:true,requireConfirm:true,human:false,timeoutMs:20000})
  assert.equal(unconf.ok,false);assert.equal(unconf.code,'send_unconfirmed')
  assert.equal(unconf.confirmed,false);assert.match(unconf.warning,/do NOT retry blindly/)
  n++;console.log('PASS executor send unconfirmed reported, no blind retry')
}

// ---- 下载按钮:顶栏弹浏览器面板,设置入口保留下载设置页,蓝色仅下载中/未查看 ----
ok('download badge opens browser-style panel for current member, not settings modal',()=>{
  const fs=require('node:fs'),path=require('node:path')
  const ws=fs.readFileSync(path.join(__dirname,'workspace.js'),'utf8')
  const wb=fs.readFileSync(path.join(__dirname,'workbench.cjs'),'utf8')
  assert.match(ws,/k==='downloads'[\s\S]{0,400}call\('downloadPanel',\{id:selected,anchor:/)
  assert.doesNotMatch(ws,/k==='downloads'\)\{await prepareDialog\(\);return downloadPanel\(\)\}/)
  assert.match(wb,/function showMainDownloadPanel\(memberId,anchor\)/)
  assert.match(wb,/source:'main'/)
  // 面板内容按成员隔离(本人 + 无成员旧记录),标题带成员名
  assert.match(wb,/downloads\.state\(\)\.items\.filter\(x=>!x\.memberId\|\|x\.memberId===m\.id\)/)
  assert.match(wb,/member:memberLabel\(m\)/)})
ok('download settings page still reachable from settings/menu, not from badge',()=>{
  const fs=require('node:fs'),path=require('node:path')
  const ws=fs.readFileSync(path.join(__dirname,'workspace.js'),'utf8')
  const st=fs.readFileSync(path.join(__dirname,'settings.js'),'utf8')
  const wb=fs.readFileSync(path.join(__dirname,'workbench.cjs'),'utf8')
  assert.match(ws,/k==='downloadSettings'[\s\S]{0,200}openSettings\('download'\)/)
  assert.match(st,/\['download','下载与保存位置'/)
  assert.match(wb,/下载与保存位置[\s\S]{0,120}focus:'downloadSettings'/)})
ok('download badge blue only while downloading or unseen, neutral otherwise',()=>{
  const fs=require('node:fs'),path=require('node:path')
  const css=fs.readFileSync(path.join(__dirname,'workspace.css'),'utf8')
  const st=fs.readFileSync(path.join(__dirname,'settings.js'),'utf8')
  assert.doesNotMatch(css,/#downloadBadge\{color:var\(--accent\)\}/)
  assert.match(css,/#downloadBadge\.ongoing,#downloadBadge\.unseen\{color:var\(--accent\)\}/)
  assert.match(st,/downloadUnseen/)
  assert.match(st,/function markDownloadsSeen\(memberId\)/)
  // 按钮只在当前成员有下载记录且不在协作中心时出现
  assert.match(st,/badge\.hidden=mode\|\|!items\.length/)
  assert.match(st,/relevantDownloads=items=>items\.filter\(x=>!x\.memberId\|\|!selected\|\|x\.memberId===selected\)/)})
ok('downloads clear by member keeps other members, clears own+legacy',()=>{
  const fs=require('node:fs'),os=require('node:os'),path=require('node:path')
  const {Downloads}=require('./downloads.cjs')
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'dl-test-'))
  try{
    const d=new Downloads(home,home,{dialog:{},shell:{}},()=>{})
    const seed=(id,memberId)=>d.items.set(id,{id,item:null,name:id,file:path.join(home,id),state:'completed',paused:false,received:1,total:1,memberId,time:1})
    seed('a','m1');seed('b','m2');seed('c',null)
    d.command({op:'clearDownloads',memberId:'m1'},null) // 清除在调用内同步完成
    assert.deepEqual([...d.items.keys()],['b'])
  }finally{fs.rmSync(home,{recursive:true,force:true})}})

// ---- 悬浮缩放:16:9 外框 + 1024 基准 + zoom 保存/恢复 ----
ok('float bounds normalize to 16:9, old 520x380 migrates keeping width',()=>{
  const area={x:0,y:0,width:1920,height:1040}
  assert.deepEqual(policy.normalizeFloatBounds({width:520,height:380},area),
    {x:1920-520-24,y:1040-293-24,width:520,height:293})
  const kept=policy.normalizeFloatBounds({x:100,y:100,width:640,height:480},area)
  assert.equal(kept.width,640);assert.equal(kept.height,360);assert.equal(kept.x,100);assert.equal(kept.y,100)
  const min=policy.normalizeFloatBounds({width:200,height:900},area)
  assert.equal(min.width,policy.FLOAT_MIN_WIDTH);assert.equal(min.height,policy.FLOAT_MIN_HEIGHT)
  const tall=policy.normalizeFloatBounds({width:3000},area)
  assert.ok(tall.height<=area.height);assert.ok(Math.abs(tall.width/tall.height-16/9)<0.01)
  const off=policy.normalizeFloatBounds({x:5000,y:5000,width:520},area)
  assert.ok(off.x+off.width<=area.width&&off.y+off.height<=area.height)})
ok('float zoom = content width / 1024, drag follow keeps viewport 1024',()=>{
  assert.equal(policy.FLOAT_BASE_WIDTH,1024)
  assert.equal(policy.floatZoom(512),0.5)
  assert.equal(policy.floatZoom(768),0.75)
  for(const w of [400,520,640,800])assert.equal(Math.round((w-8)/policy.floatZoom(w-8)),1024)})
ok('float zoom enter saves front zoom once, exit restores it',()=>{
  let st=policy.enterFloatZoomState({},1.25,512)
  assert.equal(st.frontZoom,1.25);assert.equal(st.zoom,0.5)
  st=policy.enterFloatZoomState(st,0.5,640) // 悬浮内拖拽跟随不覆盖前台记忆
  assert.equal(st.frontZoom,1.25);assert.equal(st.zoom,0.625)
  const out=policy.exitFloatZoomState(st)
  assert.equal(out.zoom,1.25);assert.equal(out.frontZoom,1.25) // 前台偏好保留不清掉,防漂移
  assert.equal(policy.exitFloatZoomState({}).zoom,1)
  assert.equal(policy.exitFloatZoomState({}).frontZoom,1)}) // 悬浮新建标签无记忆回 100%
ok('mode change deferred while agent operating, manual still immediate',()=>{
  assert.equal(policy.decideModeChange({minimized:false,operating:1},{manual:false}).defer,true)
  assert.equal(policy.decideModeChange({minimized:false,operating:1},{manual:false}).reason,'agent-operating')
  assert.equal(policy.decideModeChange({minimized:false,operating:1},{manual:true}).apply,true)
  assert.equal(policy.decideModeChange({minimized:false,operating:0},{manual:false}).apply,true)})
ok('float wiring: aspect lock, zoom apply/restore, shortcuts disabled in float',()=>{
  const fs=require('node:fs'),path=require('node:path')
  const wb=fs.readFileSync(path.join(__dirname,'workbench.cjs'),'utf8')
  assert.match(wb,/setAspectRatio\(winPolicy\.FLOAT_ASPECT\)/)
  assert.match(wb,/setAspectRatio\(0\)/) // 切回前台解除锁定
  assert.match(wb,/normalizeFloatBounds\(entry\.floatBounds/)
  assert.match(wb,/minWidth:winPolicy\.FLOAT_MIN_WIDTH,minHeight:winPolicy\.FLOAT_MIN_HEIGHT/)
  assert.match(wb,/function applyFloatZoom\(entry\)/)
  assert.match(wb,/function restoreFrontZoom\(entry\)/)
  assert.match(wb,/tab\.frontZoom=winPolicy\.initialFrontZoom\(entry\.mode\)/)
  assert.match(wb,/if\(entry&&entry\.mode==='float'\)return Math\.round\(wc\.getZoomFactor\(\)\*100\)/)
  assert.match(wb,/operating:entry\.operating\|\|0/)
  assert.match(wb,/applyPendingMode\(entry\);relayout\(entry,'operating-end'\);scheduleSessionEnd/)})
ok('screenshot scale correct at float zoom 0.5 (no double-count zoom)',()=>{
  const m=core.viewportMeta({width:1024,height:570,devicePixelRatio:0.5,zoomFactor:0.5})
  assert.equal(m.rawScreenshotScale,0.5)
  assert.equal(m.viewport.width,1024);assert.equal(m.viewport.zoomFactor,0.5)
  assert.equal(core.toViewportPoint({x:256,y:142,coordinateSpace:'screenshot',screenshotScale:0.5}).x,512)})

ok('submit scoring: emoji/comment-area never beats real send key',()=>{
  const emoji=core.scoreSubmitCandidate({aria:'发送表情',iconOnly:true,nearInput:true,belowInput:true})
  const send=core.scoreSubmitCandidate({iconOnly:true,nearInput:true,rightOfInput:true,belowInput:true})
  assert.ok(emoji.score<send.score,JSON.stringify({emoji,send}))
  assert.ok(core.scoreSubmitCandidate({text:'评论区',nearInput:true}).score<60)
  assert.ok(core.scoreSubmitCandidate({text:'发布视频',nearInput:true}).score<60)
  assert.ok(core.scoreSubmitCandidate({text:'posts',nearInput:true}).score<60)
  assert.ok(core.scoreSubmitCandidate({text:'发送评论',nearInput:true}).score>=100)
  assert.ok(core.scoreSubmitCandidate({aria:'send',iconOnly:true,nearInput:true}).score>=100)})
ok('submit disabled semantic candidate kept for element_disabled, no substitute',()=>{
  const fs=require('node:fs'),path=require('node:path')
  const au=fs.readFileSync(path.join(__dirname,'automation.cjs'),'utf8')
  assert.match(au,/desc\.disabled&&semantic>=65/)
  assert.match(au,/snapshotFailed:true/)
  assert.match(au,/dipClip/) // 截图 clip CSS px -> DIP 换算
  assert.match(au,/entry\.floatWin&&!entry\.floatWin\.isDestroyed\(\)\)\?entry\.floatWin:entry\.win/)})

ok('main download panel owner=null does not crash; float has no takeover capsule',()=>{
  const fs=require('node:fs'),path=require('node:path')
  const wb=fs.readFileSync(path.join(__dirname,'workbench.cjs'),'utf8')
  assert.match(wb,/const url=tab&&tab\.hasPage/)
  assert.match(wb,/capsuleView\.setVisible\(!!entry\.session&&entry\.mode!=='float'\)/)
  assert.match(wb,/if\(entry\.mode==='float'\)return false \/\/ 悬浮无接管入口/)
  assert.match(wb,/entry\.operating>0\|\|\(!opts\.manual&&minimized\)/)})

// ---- V1.7.13:浮窗 restore 空白 / 菜单图标 / zoom 竞态 ----
ok('relayout decision: minimized never writes bounds, unsettled size retries',()=>{
  assert.deepEqual(policy.decideRelayout({mode:'float',minimized:true,width:520,height:293}),
    {apply:false,retry:false,reason:'minimized'})
  assert.equal(policy.decideRelayout({mode:'float',width:0,height:0}).retry,true)
  assert.equal(policy.decideRelayout({mode:'float',width:160,height:90}).apply,false)
  assert.equal(policy.decideRelayout({mode:'float',width:520,height:293}).apply,true)
  assert.equal(policy.decideRelayout({mode:'front',width:1180,height:820}).apply,true)
  assert.equal(policy.decideRelayout({mode:'front',width:0,height:0}).retry,true)})
ok('zoom single source: target only from mode+frontZoom, idempotent reassert',()=>{
  // 前台偏好 1.25:悬浮目标 0.5,回前台 1.25,反复进出不漂移
  let st={frontZoom:1.25}
  for(let i=0;i<5;i++){
    st=policy.zoomTarget(st,'float',512,0.5);assert.equal(st.zoom,0.5);assert.equal(st.frontZoom,1.25)
    st=policy.zoomTarget(st,'front',1180,0.5);assert.equal(st.zoom,1.25);assert.equal(st.frontZoom,1.25)}
  // origin 记忆污染当前 zoom(导航完成写入 0.5)后,前台重申仍回 1.25
  assert.equal(policy.zoomTarget({frontZoom:1.25},'front',1180,0.5).zoom,1.25)
  // 同站另一窗口悬浮写入后,本窗切标签重申悬浮目标不变
  assert.equal(policy.zoomTarget({frontZoom:1},'float',512,1.25).zoom,0.5)})
ok('zoom race sequences: float-created tab, rapid mode flips, multi-tab prefs',()=>{
  // 悬浮新建标签:frontZoom=1,不把创建刻小缩放存为前台记忆
  assert.equal(policy.initialFrontZoom('float'),1)
  assert.equal(policy.initialFrontZoom('front'),null)
  let tab={frontZoom:policy.initialFrontZoom('float')}
  tab=policy.zoomTarget(tab,'float',512,0.5);assert.equal(tab.zoom,0.5)
  tab=policy.zoomTarget(tab,'front',1180,0.5);assert.equal(tab.zoom,1) // 回前台 100% 不是 50%
  // 多标签不同前台偏好互不串扰
  const tabs=[{frontZoom:0.8},{frontZoom:1.5},{frontZoom:1}]
  const floated=tabs.map(t=>policy.zoomTarget(t,'float',512,t.frontZoom))
  assert.ok(floated.every(t=>t.zoom===0.5))
  assert.deepEqual(floated.map(t=>policy.zoomTarget(t,'front',1180,0.5).zoom),[0.8,1.5,1])
  // 快速连续进出+导航污染交错:frontZoom 恒定
  let s2={frontZoom:1.1}
  for(const [mode,cur] of [['float',1.1],['front',0.5],['float',0.5],['float',1.1],['front',0.5],['front',0.5]]){
    s2=policy.zoomTarget(s2,mode,512,cur);assert.equal(s2.frontZoom,1.1)}})
ok('restore/zoom wiring: unified relayout on restore/show/present/mode, no origin reset on close',()=>{
  const fs=require('node:fs'),path=require('node:path')
  const wb=fs.readFileSync(path.join(__dirname,'workbench.cjs'),'utf8')
  assert.match(wb,/function relayout\(entry/)
  assert.match(wb,/relayout\(entry,'float-restore'\)/)
  assert.match(wb,/relayout\(entry,'float-show'\)/)
  assert.match(wb,/relayout\(entry,'front-restore'\)/)
  assert.match(wb,/relayout\(entry,'present'\)/)
  assert.match(wb,/relayout\(entry,'exit-float'\)/)
  assert.match(wb,/if\(entry\.floatWin\.isMinimized\(\)\)return false/) // fitBrowser 最小化守卫
  assert.match(wb,/function applyTabZoom\(entry,tab\)/)
  assert.match(wb,/winPolicy\.zoomTarget/)
  assert.match(wb,/wc\.on\('did-finish-load',\(\)=>applyTabZoom\(tab\.entry,tab\)\)/)
  assert.doesNotMatch(wb,/tab\.view\.webContents\.setZoomFactor\(tab\.frontZoom\)/) // 关闭标签不再写 origin zoom
  assert.doesNotMatch(wb,/tab\.frontZoom=null/)}) // frontZoom 永不清掉
ok('menu icons: reload/sound/mute mapped, unknown label never link icon',()=>{
  const fs=require('node:fs'),path=require('node:path')
  const mp=fs.readFileSync(path.join(__dirname,'menu-preload.cjs'),'utf8')
  const grab=label=>{const m=mp.match(new RegExp("'"+label.replace(/[()]/g,'\\$&')+"':'([^']+)'"));return m&&m[1]}
  const reload=grab('重新加载'),sound=grab('开启声音（当前标签）'),mute=grab('网页静音（当前标签）'),link=grab('复制链接')
  assert.ok(reload&&sound&&mute&&link)
  assert.notEqual(reload,link);assert.notEqual(sound,link);assert.notEqual(mute,link)
  assert.notEqual(sound,mute) // 状态图标随静音状态变
  assert.equal(reload,grab('刷新')) // 与既有刷新图标一致
  for(const label of ['分离为独立窗口','新建标签页','关闭标签页','悬浮小窗','恢复窗口','复制链接地址'])
    assert.ok(grab(label),label)
  assert.match(mp,/label\.includes\('链接'\)\?'链接':'M12 12h\.1'/)}) // 未知标签中性兜底

ok('screenshot transport budget fits old relay 1MB result limit',()=>{
  assert.equal(core.screenshotMaxBytes({}),700000)
  // 700KB base64 后约 933KB,加元信息仍在旧中继 1MB 上限内
  assert.ok(Math.ceil(700000*4/3)<1000000)
  assert.equal(core.screenshotMaxBytes({maxBytes:3000000}),3000000)
  assert.equal(core.screenshotMaxBytes({maxBytes:99999999}),3500000)
  assert.equal(core.screenshotMaxBytes({maxBytes:10}),50000)
  const fs=require('node:fs'),path=require('node:path')
  const au=fs.readFileSync(path.join(__dirname,'automation.cjs'),'utf8')
  assert.match(au,/screenshotMaxBytes\(d\)/)
  assert.match(au,/transportBytes:buf\.length/)
  const rc=fs.readFileSync(path.join(__dirname,'relay-client.cjs'),'utf8')
  assert.match(rc,/imageOmitted:true/) // 回传被拒剥离图片重试,不干等 device timeout
  assert.match(rc,/relayResultError:'http '\+r\.status/)})


// ---- 点击激活型懒挂载评论框/inputs 通用修复(假 DOM)----
function fakePage(){
  const {pageScript}=require('./automation.cjs')
  const vm=require('node:vm')
  class El{
    constructor(tag,attrs={},rect={x:0,y:0,width:100,height:40}){
      this.tagName=tag.toUpperCase();this.attrs=attrs;this.children=[];this.parentElement=null
      this._rect=rect;this.shadowRoot=null;this._text=attrs._text||''
      this.isContentEditable='contenteditable'in attrs&&attrs.contenteditable!=='false'
      this.disabled=!!attrs.disabled;this.title=attrs.title||'';this.placeholder=attrs.placeholder||''
      this.value=attrs.value||'';this.className=attrs.class||'';this.id=attrs.id||''}
    get childElementCount(){return this.children.length}
    get textContent(){return this._text+this.children.map(c=>c.textContent).join('')}
    get innerText(){return this.textContent}
    getAttribute(k){return k in this.attrs?String(this.attrs[k]):null}
    getBoundingClientRect(){const r=this._rect;return {...r,left:r.x,top:r.y,right:r.x+r.width,bottom:r.y+r.height}}
    append(c){c.parentElement=this;this.children.push(c);return c}
    remove(){if(this.parentElement){const i=this.parentElement.children.indexOf(this);
      if(i>=0)this.parentElement.children.splice(i,1);this.parentElement=null}}
    getRootNode(){let cur=this;while(cur.parentElement)cur=cur.parentElement;return cur._root||documentStub}
    querySelectorAll(sel){const out=[];const walk=e=>{for(const c of e.children){if(matchSel(c,sel))out.push(c);walk(c)}};walk(this);return out}
    querySelector(sel){return this.querySelectorAll(sel)[0]||null}
    contains(e){let cur=e;while(cur){if(cur===this)return true;cur=cur.parentElement}return false}
    scrollIntoView(){}}
  function matchSimple(e,sel){
    sel=sel.trim()
    const notM=sel.match(/:not\(\[([^\]=]+)="([^"]*)"\]\)/)
    if(notM){if(e.getAttribute(notM[1])===notM[2])return false;sel=sel.replace(notM[0],'')}
    if(sel==='*')return true
    for(const am of sel.matchAll(/\[([^\]=*]+)(?:([*]?=)"([^"]*)"\s*(i)?)?\]/g)){
      const v=e.getAttribute(am[1]);if(v==null)return false
      if(am[3]!=null){const a=am[4]?v.toLowerCase():v,b=am[4]?am[3].toLowerCase():am[3];
        if(am[2]==='*='?!a.includes(b):a!==b)return false}}
    const rest=sel.replace(/\[[^\]]+\]/g,'')
    const tagM=rest.match(/^[a-zA-Z][\w-]*/)
    if(tagM&&e.tagName!==tagM[0].toUpperCase())return false
    for(const cm of rest.matchAll(/\.([\w-]+)/g))
      if(!String(e.className).split(/\s+/).includes(cm[1]))return false
    for(const im of rest.matchAll(/#([\w-]+)/g))if(e.id!==im[1])return false
    return true}
  const matchSel=(e,sel)=>sel.split(',').some(part=>matchSimple(e,part))
  const body=new El('body',{},{x:0,y:0,width:1280,height:900})
  const allEls=()=>{const out=[body];const walk=e=>{for(const c of e.children){out.push(c);walk(c)}};walk(body);return out}
  const documentStub={body,documentElement:body,title:'t',activeElement:body,
    querySelectorAll:sel=>allEls().filter(e=>matchSel(e,sel)),
    querySelector:sel=>{
      if(!sel||/(\[\[|>>|##|:::|\.\.)/.test(sel)||/[\[>+~]\s*$/.test(sel)
        ||(sel.match(/\[/g)||[]).length!==(sel.match(/\]/g)||[]).length)
        throw new SyntaxError("'"+sel+"' is not a valid selector")
      return documentStub.querySelectorAll(sel)[0]||null},
    getElementById:id=>allEls().find(e=>e.id===id)||null,
    elementFromPoint:(x,y)=>{let best=null,bestDepth=-1
      for(const e of allEls()){if(e===body||e.attrs._pointerEvents==='none')continue
        const r=e.getBoundingClientRect()
        if(x<r.left||x>=r.right||y<r.top||y>=r.bottom)continue
        let depth=0,cur=e;while(cur.parentElement){depth++;cur=cur.parentElement}
        if(depth>=bestDepth){bestDepth=depth;best=e}}
      return best},
    createTreeWalker:base=>{const nodes=[]
      const walk=e=>{if(e._text)nodes.push({nodeValue:e._text,parentElement:e});
        for(const c of e.children)walk(c)}
      walk(base===documentStub?body:base);let i=0
      return {nextNode:()=>nodes[i++]||null}}}
  body._root=documentStub
  const sandbox={document:documentStub,innerWidth:1280,innerHeight:900,scrollX:0,scrollY:0,
    location:{href:'https://example.com/'},devicePixelRatio:1,
    getComputedStyle:e=>({visibility:e.attrs._visibility||'visible',
      display:e.attrs._display||'block',opacity:e.attrs._opacity||'1',
      cursor:e.attrs._cursor||'auto',pointerEvents:e.attrs._pointerEvents||'auto'}),
    NodeFilter:{SHOW_TEXT:4}}
  sandbox.window=sandbox
  return {El,body,document:documentStub,
    run:(kind,arg)=>vm.runInNewContext(pageScript(kind,arg),sandbox)}}

ok('lazy-mount placeholder zone in state inputs; submit nearText not-activated, no search fallback',()=>{
  const fp=fakePage();const {El,body}=fp
  const searchBox=body.append(new El('div',{},{x:100,y:20,width:500,height:50}))
  searchBox.append(new El('input',{placeholder:'搜索',type:'text'},{x:110,y:30,width:380,height:32}))
  const searchSend=searchBox.append(new El('button',{_text:'发送'},{x:510,y:30,width:60,height:32}))
  const zone=body.append(new El('div',{class:'x9f2',_text:'说点什么...',_cursor:'text'},
    {x:100,y:700,width:500,height:44}))
  const st=fp.run('state',{})
  const zoneInput=st.inputs.find(i=>i.activatable)
  assert.ok(zoneInput,JSON.stringify(st.inputs))
  assert.equal(zoneInput.placeholder,'说点什么...');assert.equal(zoneInput.activation,'click')
  assert.equal(zoneInput.rect.y,700);assert.equal(zoneInput.editable,false)
  assert.ok(!st.buttons.includes('说点什么...'))
  const loc=fp.run('locate',{text:'说点什么',scrollIntoView:false})
  assert.equal(loc.ok,true);assert.equal(loc.activatable,true);assert.equal(loc.editable,false)
  assert.equal(loc.placeholder,'说点什么...')
  const sub=fp.run('locate',{intent:'submit',nearText:'说点什么',scrollIntoView:false})
  assert.equal(sub.ok,false);assert.equal(sub.code,'input_not_activated')
  assert.equal(sub.layer,'automation');assert.equal(sub.stage,'locate');assert.equal(sub.retryable,true)
  assert.equal(sub.placeholder,'说点什么...');assert.equal(sub.candidates.length,0)
  // 模拟点击后懒挂载:编辑器 role=combobox contenteditable tabindex=-1 + 独立占位覆盖层
  zone.remove()
  const box=body.append(new El('div',{},{x:100,y:700,width:500,height:60}))
  box.append(new El('div',{role:'combobox',contenteditable:'true',tabindex:'-1'},
    {x:100,y:700,width:500,height:44}))
  box.append(new El('span',{_text:'说点什么...',_pointerEvents:'none'},
    {x:112,y:712,width:200,height:20}))
  const loc2=fp.run('locate',{text:'说点什么',scrollIntoView:false})
  assert.equal(loc2.ok,true,JSON.stringify(loc2))
  assert.equal(loc2.editable,true);assert.equal(loc2.activatable,false)
  assert.equal(loc2.placeholder,'说点什么...');assert.equal(loc2.placeholderSource,'overlay')
  assert.equal(loc2.occluded,false)
  const st2=fp.run('state',{})
  assert.ok(st2.inputs.some(i=>i.editable&&i.placeholder==='说点什么...'))
  assert.ok(!st2.inputs.some(i=>i.activatable&&i.placeholder==='说点什么...'),
    'overlay must not duplicate as activatable zone')})

ok('activatable via data-placeholder and semantic class; plain text div is not',()=>{
  const fp=fakePage();const {El,body}=fp
  body.append(new El('div',{'data-placeholder':'聊聊你的看法'},{x:100,y:600,width:400,height:40}))
  body.append(new El('div',{class:'comment-input-placeholder',_text:'随便聊聊'},{x:100,y:660,width:400,height:40}))
  body.append(new El('div',{class:'plain',_text:'随便聊聊'},{x:100,y:720,width:400,height:40}))
  const st=fp.run('state',{})
  const zones=st.inputs.filter(i=>i.activatable)
  assert.equal(zones.map(z=>z.placeholder).sort().join('|'),['聊聊你的看法','随便聊聊'].sort().join('|'))
  const loc=fp.run('locate',{text:'聊聊你的看法',scrollIntoView:false})
  assert.equal(loc.activatable,true);assert.ok(loc.activatableBasis.includes('data-placeholder'))})

ok('placeholder association via aria-labelledby and aria-label',()=>{
  const fp=fakePage();const {El,body}=fp
  body.append(new El('label',{id:'cmt-label',_text:'写下你的评论'},{x:100,y:100,width:160,height:24}))
  body.append(new El('div',{contenteditable:'true','aria-labelledby':'cmt-label'},
    {x:100,y:140,width:400,height:60}))
  body.append(new El('div',{contenteditable:'true','aria-label':'添加评论'},
    {x:100,y:240,width:400,height:60}))
  const a=fp.run('locate',{text:'写下你的评论',scrollIntoView:false})
  assert.equal(a.editable,true);assert.equal(a.placeholder,'写下你的评论')
  assert.equal(a.placeholderSource,'aria-labelledby')
  const b=fp.run('locate',{text:'添加评论',scrollIntoView:false})
  assert.equal(b.editable,true);assert.equal(b.placeholder,'添加评论')
  assert.equal(b.placeholderSource,'aria-label')})

ok('tabindex=-1 semantic editors kept, plain tabindex=-1 dropped',()=>{
  const fp=fakePage();const {El,body}=fp
  body.append(new El('div',{role:'textbox',tabindex:'-1','data-placeholder':'回复一下'},
    {x:100,y:500,width:400,height:44}))
  body.append(new El('div',{contenteditable:'true',tabindex:'-1','aria-label':'添加评论'},
    {x:100,y:560,width:400,height:44}))
  body.append(new El('div',{tabindex:'-1',_text:'随机文字'},{x:100,y:620,width:400,height:44}))
  const st=fp.run('state',{})
  assert.ok(st.inputs.some(i=>i.placeholder==='回复一下'&&i.editable))
  assert.ok(st.inputs.some(i=>i.placeholder==='添加评论'&&i.editable))
  assert.ok(!st.elements.some(i=>i.text==='随机文字'))
  assert.equal(fp.run('locate',{text:'随机文字',scrollIntoView:false}).ok,false)
  const loc=fp.run('locate',{text:'回复一下',scrollIntoView:false})
  assert.equal(loc.ok,true);assert.equal(loc.editable,true)})

ok('vis relaxed: zero-height editor/zone with visible placeholder or container',()=>{
  const fp=fakePage();const {El,body}=fp
  const box=body.append(new El('div',{},{x:100,y:690,width:500,height:60}))
  box.append(new El('div',{contenteditable:'true'},{x:100,y:700,width:400,height:0}))
  box.append(new El('span',{_text:'说点什么...',_pointerEvents:'none'},
    {x:112,y:710,width:200,height:20}))
  const box2=body.append(new El('div',{},{x:100,y:780,width:500,height:50}))
  box2.append(new El('div',{_text:'写评论...',_cursor:'text'},{x:100,y:790,width:300,height:0}))
  const st=fp.run('state',{})
  const ed=st.inputs.find(i=>i.editable&&i.placeholder==='说点什么...')
  assert.ok(ed,JSON.stringify(st.inputs));assert.equal(ed.visible,true)
  assert.ok(ed.rect.height>0);assert.equal(ed.rectAdjusted,true)
  const zone=st.inputs.find(i=>i.activatable&&i.placeholder==='写评论...')
  assert.ok(zone,JSON.stringify(st.inputs));assert.equal(zone.visible,true)
  assert.ok(zone.rect.height>0)
  const loc=fp.run('locate',{text:'说点什么',scrollIntoView:false})
  assert.equal(loc.ok,true);assert.equal(loc.visible,true);assert.ok(loc.rect.height>0)})

ok('findAnchor nearText/nearSelector mismatch errors, never falls back to search box',()=>{
  const fp=fakePage();const {El,body}=fp
  const searchBox=body.append(new El('div',{},{x:100,y:20,width:500,height:50}))
  searchBox.append(new El('input',{placeholder:'搜索',type:'text'},{x:110,y:30,width:380,height:32}))
  searchBox.append(new El('button',{_text:'发送'},{x:510,y:30,width:60,height:32}))
  const miss=fp.run('locate',{intent:'submit',nearText:'不存在的评论框',scrollIntoView:false})
  assert.equal(miss.ok,false);assert.equal(miss.code,'anchor_not_found')
  assert.match(miss.error,/not falling back/);assert.equal(miss.candidates.length,0)
  const missSel=fp.run('locate',{intent:'submit',nearSelector:'.missing-box',scrollIntoView:false})
  assert.equal(missSel.ok,false);assert.equal(missSel.code,'anchor_not_found')
  const hit=fp.run('locate',{intent:'submit',nearText:'搜索',scrollIntoView:false})
  assert.equal(hit.ok,true,JSON.stringify(hit));assert.equal(hit.text,'发送')})

ok('illegal selector surfaces invalid_selector with layer/stage',()=>{
  const fp=fakePage();const {El,body}=fp
  body.append(new El('div',{_text:'说点什么...',_cursor:'text'},{x:100,y:700,width:400,height:44}))
  for(const r of [fp.run('locate',{selector:'div[[',scrollIntoView:false}),
    fp.run('locate',{intent:'submit',nearSelector:'div[[',scrollIntoView:false})]){
    assert.equal(r.ok,false);assert.equal(r.code,'invalid_selector')
    assert.equal(r.layer,'automation');assert.equal(r.stage,'locate');assert.equal(r.retryable,false)}
  const sc=fp.run('scrollInfo',{selector:'div[['})
  assert.equal(sc.code,'invalid_selector');assert.equal(sc.stage,'scroll');assert.equal(sc.found,false)})

ok('two identical placeholder zones stay ambiguous, no mistaken touch',()=>{
  const fp=fakePage();const {El,body}=fp
  body.append(new El('div',{_text:'说点什么...',_cursor:'text'},{x:100,y:600,width:400,height:44}))
  body.append(new El('div',{_text:'说点什么...',_cursor:'text'},{x:100,y:700,width:400,height:44}))
  const loc=fp.run('locate',{text:'说点什么',scrollIntoView:false})
  const zones=loc.candidates.filter(c=>c.activatable)
  assert.equal(zones.length,2)
  assert.equal(core.pickCandidate(loc.candidates,{}).code,'ambiguous_match')})

ok('help documents activatable placeholder flow and anchor errors',()=>{
  const h=core.helpDoc()
  assert.match(h.actions.state,/activatable/)
  assert.match(h.actions.fill,/willActivate/)
  assert.match(h.actions.click,/input_not_activated/)
  assert.match(h.actions.click,/invalid_selector/)})

async function lazyExecutorTests(){
  const {createExecutor}=require('./automation.cjs')
  const fs=require('node:fs'),os=require('node:os'),path=require('node:path')
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'auto-lazy-'))
  let mounted=false,typed='';const cdp=[]
  const zone={tag:'DIV',text:'说点什么...',aria:'',role:'',editable:false,activatable:true,
    activation:'click',activatableBasis:['placeholder-text','cursor:text'],
    placeholder:'说点什么...',value:'',rawValue:'',placeholderOnly:true,
    visible:true,occluded:false,disabled:false,rect:{x:100,y:700,width:500,height:44},
    inViewport:true,inShadow:false,score:110,matchedField:'placeholder'}
  const editor={tag:'DIV',text:'',aria:'',role:'combobox',editable:true,activatable:false,
    placeholder:'说点什么...',placeholderSource:'overlay',value:'',rawValue:'',
    placeholderOnly:true,visible:true,occluded:false,disabled:false,
    rect:{x:100,y:700,width:500,height:44},inViewport:true,inShadow:false,
    score:115,matchedField:'placeholder'}
  const wc={isLoading:()=>false,isDestroyed:()=>false,getURL:()=>'https://example.com/',
    getTitle:()=>'Example',getZoomFactor:()=>1,
    debugger:{isAttached:()=>true,sendCommand:async(method,params)=>{
      cdp.push({method,params})
      if(params&&params.type==='mouseReleased'&&!mounted)mounted=true // 点击占位区懒挂载
      if(params&&params.type==='char')typed+=params.text
      return {}}},
    executeJavaScript:async script=>{
      const kind=(script.match(/const kind="(\w+)"/)||[])[1]
      if(kind==='viewport')return {url:'https://example.com/',title:'Example',
        viewport:{width:1280,height:900,devicePixelRatio:1,scrollX:0,scrollY:0}}
      if(kind==='state')return {url:'https://example.com/',title:'Example',text:'',buttons:[],
        inputs:[mounted?{...editor,value:typed,rawValue:typed}:zone],elements:[],
        viewport:{width:1280,height:900,devicePixelRatio:1,scrollX:0,scrollY:0},errors:[]}
      if(kind==='locate'&&script.includes('"intent":"submit"'))
        return {ok:false,code:'input_not_activated',layer:'automation',stage:'locate',
          retryable:true,placeholder:'说点什么...',candidates:[],
          error:'submit anchor matched a click-to-activate placeholder zone; type first'}
      if(kind==='locate'&&script.includes('div[['))
        return {ok:false,code:'invalid_selector',layer:'automation',stage:'locate',
          retryable:false,selector:'div[[',candidates:[],error:'invalid selector "div[[": bad'}
      if(kind==='locate')return mounted
        ?{ok:true,...editor,value:typed,candidates:[{index:0,...editor,value:typed}]}
        :{ok:true,...zone,candidates:[{index:0,...zone}]}
      if(kind==='read')return {ok:true,value:typed,rawValue:typed,placeholder:'说点什么...'}
      return {ok:true}}}
  const tab={id:'tab1',view:{webContents:wc}}
  const entry={mode:'front',activeTabId:'tab1',
    win:{isDestroyed:()=>false,isMinimized:()=>false,isVisible:()=>true},
    activateTab:()=>{},closeTab:()=>true,navigateTab:()=>true}
  const execute=createExecutor({home,getMember:()=>({id:'m1',code:'B',fileWhitelist:[]}),
    openEntry:()=>({entry,tab,isNew:true}),resolveTab:()=>({entry,tab}),
    listTabs:()=>[{tabId:'tab1',active:true}],log:()=>{},isPaused:()=>false})
  const releases=()=>cdp.filter(c=>c.params&&c.params.type==='mouseReleased').length
  const chars=()=>cdp.filter(c=>c.params&&c.params.type==='char').length
  const pv=await execute({member:'B',action:'type',text:'说点什么',value:'你好',preview:true,human:false})
  assert.equal(pv.ok,true);assert.equal(pv.preview,true)
  assert.equal(pv.hit.activatable,true);assert.equal(pv.hit.willActivate,true)
  assert.equal(pv.hit.placeholder,'说点什么...')
  assert.equal(releases(),0);assert.equal(chars(),0);assert.equal(mounted,false)
  n++;console.log('PASS executor type preview shows will-activate zone, no click/input')
  const sub=await execute({member:'B',action:'click',intent:'submit',nearText:'说点什么',
    allowSend:true,confirmSend:true,human:false})
  assert.equal(sub.ok,false);assert.equal(sub.code,'input_not_activated')
  assert.equal(sub.layer,'automation');assert.equal(sub.stage,'locate');assert.equal(sub.retryable,true)
  assert.equal(releases(),0) // 未激活时不点任何发送键,不回退搜索框
  n++;console.log('PASS executor submit nearText unactivated errors before clicking')
  const badSel=await execute({member:'B',action:'click',selector:'div[[',human:false})
  assert.equal(badSel.ok,false);assert.equal(badSel.code,'invalid_selector')
  assert.equal(badSel.layer,'automation');assert.equal(badSel.stage,'locate')
  assert.equal(releases(),0)
  n++;console.log('PASS executor illegal selector surfaces code/layer/stage')
  const typedRes=await execute({member:'B',action:'type',text:'说点什么',value:'你好',human:false})
  assert.equal(typedRes.ok,true,JSON.stringify(typedRes).slice(0,400))
  assert.equal(typedRes.activated,true);assert.equal(typedRes.activation.placeholder,'说点什么...')
  assert.equal(typedRes.value,'你好');assert.equal(typed,'你好')
  assert.ok(releases()>=2) // 激活点击 + 编辑器聚焦点击
  n++;console.log('PASS executor type activates placeholder zone, waits mount, types+verifies')
  fs.rmSync(home,{recursive:true,force:true})}


// AI cursor: blue arrow asset + 30px display + hotspot (4.4,3.4) + ripple centered on hotspot
{const fs2=require('fs'),path2=require('path')
 const auto=fs2.readFileSync(path2.join(__dirname,'automation.cjs'),'utf8')
 assert.ok(auto.includes('width="30" height="30" viewBox="0 0 256 256"'),'cursor 30px')
 assert.ok(auto.includes("x-4.4")&&auto.includes("y-3.4"),'cursor hotspot offset')
 assert.ok(auto.includes('left:-2.6px;top:-3.6px'),'ripple centered on hotspot')
 assert.ok(auto.includes('transform-origin:4.4px 3.4px'),'click scale pivot at tip')
 for(const f of ['ai-cursor.png','ai-cursor.svg']){
   const fp=path2.join(__dirname,'assets',f)
   assert.ok(fs2.existsSync(fp)&&fs2.statSync(fp).size>500,'cursor asset '+f)}
 n++;console.log('PASS ai cursor blue arrow 30px hotspot+ripple+assets')}

executorTests().then(lazyExecutorTests).then(()=>{console.log(`ALL PASS (${n})`)}).catch(e=>{console.error(e);process.exit(1)})
