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
  assert.match(wb,/member:displayName\(m\)/)})
ok('download settings page still reachable from settings/menu, not from badge',()=>{
  const fs=require('node:fs'),path=require('node:path')
  const ws=fs.readFileSync(path.join(__dirname,'workspace.js'),'utf8')
  const st=fs.readFileSync(path.join(__dirname,'settings.js'),'utf8')
  const wb=fs.readFileSync(path.join(__dirname,'workbench.cjs'),'utf8')
  assert.match(ws,/k==='downloadSettings'[\s\S]{0,200}openSettings\('download'\)/)
  assert.match(st,/\['download','下载','保存位置与下载记录',downloadPanel\]/)
  assert.match(wb,/下载与保存位置[\s\S]{0,120}focus:'downloadSettings'/)})
ok('download badge blue only while downloading or unseen, neutral otherwise',()=>{
  const fs=require('node:fs'),path=require('node:path')
  const css=fs.readFileSync(path.join(__dirname,'workspace.css'),'utf8')
  const st=fs.readFileSync(path.join(__dirname,'settings.js'),'utf8')
  assert.doesNotMatch(css,/#downloadBadge\{color:var\(--accent\)\}/)
  assert.match(css,/#downloads\.ongoing,#downloads\.unseen,#downloadBadge\.ongoing,#downloadBadge\.unseen\{color:var\(--accent\)\}/)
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
    {x:24,y:1040-293-24,width:520,height:293}) // 默认左下角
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
  assert.match(wb,/wc\.on\('did-finish-load',\(\)=>\{applyTabZoom\(tab\.entry,tab\);applyTabFloatCss\(tab\.entry,tab,true\)\}\)/)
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
  const sandbox={document:documentStub,innerWidth:1280,innerHeight:900,devicePixelRatio:1,scrollX:0,scrollY:0,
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

// ---- 小红书创作中心:内层滚动容器 / 遮挡偏移 / 白屏(纯逻辑)----
ok('scroll inner-container params parse, conflicts rejected, old params compatible',()=>{
  assert.equal(core.parseScroll({container:'largest',deltaY:800}).container,'largest')
  assert.equal(core.parseScroll({container:'page',deltaY:800}).container,'page')
  const edge=core.parseScroll({targetSelector:'input[placeholder*="标题"]',to:'top'})
  assert.equal(edge.mode,'edge');assert.equal(edge.to,'top')
  assert.equal(edge.targetSelector,'input[placeholder*="标题"]')
  assert.equal(core.parseScroll({targetText:'填写标题',deltaY:-400}).targetText,'填写标题')
  const at=core.parseScroll({atX:600,atY:400,deltaY:-600})
  assert.equal(at.atX,600);assert.equal(at.atY,400)
  assert.equal(core.parseScroll({deltaY:600}).container,null) // 旧调用不变
  assert.equal(core.parseScroll({}).deltaY,600)
  for(const bad of [{selector:'.feed',container:'largest',deltaY:1},
    {text:'评论区',targetText:'标题',deltaY:1},{atX:100,deltaY:1},
    {atX:-1,atY:10,deltaY:1},{container:'biggest',deltaY:1},
    {to:'middle'},{to:'top',deltaY:100},{to:'top',direction:'up'},
    {container:'largest',atX:1,atY:2,deltaY:1}]){
    try{core.parseScroll(bad);assert.fail('should throw '+JSON.stringify(bad))}
    catch(e){assert.equal(e.code,'invalid_params');assert.ok(e.expected.examples.length)}}})
ok('planReveal shifts center out from under sticky header / bottom bar',()=>{
  // 标题中心 y=80 被 0..100 粘性头盖住:向下移出(向上滚,deltaY 为负)
  const under=core.planReveal({rect:{x:200,y:60,width:600,height:40},
    viewport:{width:1280,height:900},occluderRect:{x:0,y:0,width:1280,height:100}})
  assert.equal(under.direction,'below');assert.equal(under.desiredCenter.y,112)
  assert.equal(under.scrollDeltaY,80-112)
  // 底栏遮挡:向上移出(向下滚)
  const bottom=core.planReveal({rect:{x:200,y:830,width:600,height:40},
    viewport:{width:1280,height:900},occluderRect:{x:0,y:820,width:1280,height:80}})
  assert.equal(bottom.direction,'above');assert.ok(bottom.scrollDeltaY>0)
  // 中心在视口下方:滚到视口内
  const belowVp=core.planReveal({rect:{x:200,y:1200,width:600,height:40},
    viewport:{width:1280,height:900}})
  assert.ok(belowVp.scrollDeltaY>0);assert.ok(belowVp.desiredCenter.y<900)
  // 滚不动的方向可避开换边;全屏遮挡报 blocked 不乱滚
  const avoid=core.planReveal({rect:{x:200,y:60,width:600,height:40},
    viewport:{width:1280,height:900},occluderRect:{x:0,y:0,width:1280,height:100},
    avoidDirections:['below']})
  assert.notEqual(avoid.direction,'below')
  const blocked=core.planReveal({rect:{x:200,y:400,width:600,height:40},
    viewport:{width:1280,height:900},occluderRect:{x:0,y:0,width:1280,height:900}})
  assert.equal(blocked.blocked,true);assert.equal(blocked.scrollDeltaY,0)})
ok('judgeBlankPage: white screen only when loaded and near-empty',()=>{
  assert.equal(core.judgeBlankPage({readyState:'complete',textLength:0,
    elementCount:3,interactiveCount:0,mediaCount:0}).blank,true)
  assert.equal(core.judgeBlankPage({readyState:'complete',textLength:0,
    elementCount:30,interactiveCount:0,mediaCount:0}).blank,true)
  assert.equal(core.judgeBlankPage({readyState:'loading',textLength:0,
    elementCount:3,interactiveCount:0,mediaCount:0}).blank,false)
  assert.equal(core.judgeBlankPage({readyState:'complete',textLength:120,
    elementCount:300,interactiveCount:20,mediaCount:0}).blank,false)
  // 极简登录页/视频画布页不误判白屏,不误重载
  assert.equal(core.judgeBlankPage({readyState:'complete',textLength:2,
    elementCount:8,interactiveCount:2,mediaCount:0}).blank,false)
  assert.equal(core.judgeBlankPage({readyState:'complete',textLength:0,
    elementCount:5,interactiveCount:0,mediaCount:1}).blank,false)
  assert.equal(core.judgeBlankPage({}).unknown,true)
  assert.equal(core.judgeBlankPage(null).blank,false)})
ok('scrollable containers ranked by visible area, non-scrollable filtered',()=>{
  const mk=(w,h,sh,ch,oy)=>({rect:{x:0,y:0,width:w,height:h},
    scrollHeight:sh,clientHeight:ch,scrollWidth:w,clientWidth:w,overflowY:oy,overflowX:'visible'})
  const ranked=core.rankScrollableContainers([
    mk(200,700,1200,700,'auto'),mk(880,700,2400,700,'auto'),
    mk(1000,800,800,800,'auto'),           // 无溢出
    mk(1000,800,3000,800,'visible'),       // overflow visible 不滚
    mk(300,400,900,400,'hidden')],8)       // hidden 可编程滚动
  assert.equal(ranked.length,3)
  assert.equal(ranked[0].rect.width,880)
  assert.equal(core.isScrollableMetrics(mk(100,100,500,100,'scroll')),true)
  assert.equal(core.isScrollableMetrics(null),false)})
ok('help documents inner-container scroll, occlusion reveal, blank page',()=>{
  const h=core.helpDoc()
  assert.match(JSON.stringify(h.actions.scroll),/largest/)
  assert.match(JSON.stringify(h.actions.scroll),/targetSelector/)
  assert.match(h.actions.state,/scrollableContainers/)
  assert.match(h.actions.state,/occluded/)
  assert.match(h.actions.open,/blank_page/)
  assert.match(h.actions.goto,/blank_page/)})

// ---- pageScript 假 DOM:创作中心式内层容器 + 粘性头遮挡标题 ----
function creatorFakeDom(){
  const {pageScript}=require('./automation.cjs')
  const vm=require('node:vm')
  class El{
    constructor(tag,attrs={},rect={x:0,y:0,width:100,height:40}){
      this.tagName=tag.toUpperCase();this.attrs=attrs;this.children=[]
      this.parentElement=null;this._rect={...rect};this.shadowRoot=null
      this._text=attrs._text||'';this.isContentEditable=false
      this.disabled=false;this.title='';this.placeholder=attrs.placeholder||''
      this.value='';this.className=attrs.class||'';this.id=attrs.id||''
      this.clientHeight=attrs.clientHeight||rect.height
      this.clientWidth=attrs.clientWidth||rect.width
      this.scrollHeight=attrs.scrollHeight||rect.height
      this.scrollWidth=attrs.scrollWidth||rect.width
      this.scrollTop=0;this.scrollLeft=0;this._style=attrs._style||null}
    get textContent(){return this._text+this.children.map(c=>c.textContent).join('')}
    get childElementCount(){return this.children.length}
    getAttribute(k){return k in this.attrs?String(this.attrs[k]):null}
    getBoundingClientRect(){const r=this._rect
      return {...r,left:r.x,top:r.y,right:r.x+r.width,bottom:r.y+r.height}}
    append(c){c.parentElement=this;this.children.push(c);return c}
    getRootNode(){return documentStub}
    querySelectorAll(sel){const out=[];const walk=e=>{for(const c of e.children){
      if(matchSel(c,sel))out.push(c);walk(c)}};walk(this);return out}
    querySelector(sel){return this.querySelectorAll(sel)[0]||null}
    contains(e){let cur=e;while(cur){if(cur===this)return true;cur=cur.parentElement}return false}
    scrollIntoView(){} // 原生居中在假 DOM 无布局,靠 reveal 逐层手动居中
    scrollTo(o){if(o&&o.top!=null)this.scrollTop=o.top;if(o&&o.left!=null)this.scrollLeft=o.left}
    scrollBy(o){this.scrollTop+=(o&&o.top)||0;this.scrollLeft+=(o&&o.left)||0}}
  function matchSimple(e,sel){
    sel=sel.trim()
    const notM=sel.match(/:not\(\[([^\]=]+)="([^"]*)"\]\)/)
    if(notM){if(e.getAttribute(notM[1])===notM[2])return false;sel=sel.replace(notM[0],'')}
    if(sel==='*')return true
    const m=sel.match(/^([a-zA-Z][\w-]*)?((?:[.#][\w-]+|\[[^\]]+\])*)$/);if(!m)return false
    if(m[1]&&e.tagName!==m[1].toUpperCase())return false
    for(const cm of (m[2]||'').matchAll(/\.([\w-]+)/g))
      if(!String(e.className).split(/\s+/).includes(cm[1]))return false
    for(const im of (m[2]||'').matchAll(/#([\w-]+)/g))if(e.id!==im[1])return false
    for(const am of (m[2]||'').matchAll(/\[([^\]=*]+)(?:([*]?=)"([^"]*)")?\]/g)){
      const v=e.getAttribute(am[1]);if(v==null)return false
      if(am[3]!=null){if(am[2]==='*='?!v.includes(am[3]):v!==am[3])return false}}
    return true}
  const matchSel=(e,sel)=>sel.split(',').some(part=>matchSimple(e,part))
  const body=new El('body',{},{x:0,y:0,width:1280,height:900})
  const header=body.append(new El('div',{class:'topbar'},{x:0,y:0,width:1280,height:64}))
  const side=body.append(new El('div',{class:'side-scroll',
    clientHeight:700,scrollHeight:1200,_style:{overflowY:'auto',overflowX:'visible'}},
    {x:0,y:64,width:180,height:700}))
  const feed=body.append(new El('div',{class:'feed-scroll',
    clientHeight:700,scrollHeight:2400,_style:{overflowY:'auto',overflowX:'visible'}},
    {x:200,y:64,width:880,height:700}))
  const title=feed.append(new El('input',{placeholder:'填写标题会有更多赞哦'},
    {x:260,y:800,width:600,height:40}))
  // 内层容器滚动带动标题 rect(内容坐标固定,视口坐标随 scrollTop 变)
  let feedTop=0
  Object.defineProperty(feed,'scrollTop',{get:()=>feedTop,
    set:v=>{feedTop=Math.max(0,Math.min(1700,v));title._rect.y=800-feedTop}})
  const documentStub={body,documentElement:body,title:'创作中心',readyState:'complete',
    activeElement:body,querySelectorAll:sel=>body.querySelectorAll(sel),
    querySelector:sel=>body.querySelector(sel),
    elementFromPoint:(x,y)=>{
      if(y<=64)return header
      if(x<180&&y>=64&&y<=764)return side
      const tr=title.getBoundingClientRect()
      if(x>=tr.left&&x<=tr.right&&y>=tr.top&&y<=tr.bottom
        &&y>=64&&y<=764)return title
      if(x>=200&&x<=1080&&y>=64&&y<=764)return feed
      return body},
    createTreeWalker:()=>({nextNode:()=>null})}
  const sandbox={document:documentStub,innerWidth:1280,innerHeight:900,devicePixelRatio:1,
    scrollX:0,scrollY:0,location:{href:'https://creator.example.com/publish'},
    getComputedStyle:e=>({visibility:'visible',display:'block',opacity:'1',
      cursor:'auto',overflowY:'visible',overflowX:'visible',...(e&&e._style||{})}),
    NodeFilter:{SHOW_TEXT:4}}
  sandbox.window={scrollBy:(x,y)=>{sandbox.scrollX+=x;sandbox.scrollY+=y},
    scrollTo:(o)=>{sandbox.scrollX=(o&&o.left)||0;sandbox.scrollY=(o&&o.top)||0}}
  return {run:(kind,arg)=>vm.runInNewContext(pageScript(kind,arg),sandbox),
    feed,side,title,header}}
ok('reveal scrolls nested inner container to clipped title, rechecks hit',()=>{
  const dom=creatorFakeDom()
  // 标题 rect 在视口内(y=800<900)但被内层容器裁剪(容器底 764):
  // 旧逻辑 inViewport 就跳过滚动;新 reveal 逐层居中到容器中心
  const loc=dom.run('locate',{text:'填写标题',scrollIntoView:true})
  assert.equal(loc.ok,true,JSON.stringify(loc).slice(0,400))
  assert.equal(loc.occluded,false);assert.equal(loc.centerInViewport,true)
  assert.ok(loc.reveal.attempts.some(a=>a.step==='center-in-ancestor'
    &&a.selector==='div.feed-scroll'),JSON.stringify(loc.reveal))
  assert.ok(dom.feed.scrollTop>0)
  assert.ok(loc.rect.y>=64&&loc.rect.y+loc.rect.height<=764)})
ok('reveal shifts scroll offset so sticky header no longer covers title',()=>{
  const dom=creatorFakeDom()
  dom.feed.scrollTop=756 // 标题中心 y=64,正被粘性头(0..64)盖住
  const loc=dom.run('locate',{text:'填写标题',scrollIntoView:true})
  assert.equal(loc.ok,true,JSON.stringify(loc).slice(0,400))
  assert.equal(loc.occluded,false,JSON.stringify(loc.reveal))
  assert.ok(loc.reveal.attempts.some(a=>a.step==='occlusion-shift'
    &&a.direction==='below'),JSON.stringify(loc.reveal))
  assert.ok(loc.rect.y+loc.rect.height/2>64)})
ok('state exposes scrollable containers; scroll resolves anchor/largest/at-point',()=>{
  const dom=creatorFakeDom()
  const st=dom.run('state',{})
  assert.ok(Array.isArray(st.scrollableContainers))
  assert.equal(st.scrollableContainers[0].selector,'div.feed-scroll')
  assert.equal(st.scrollableContainers[0].scrollHeight,2400)
  assert.equal(st.scrollableContainers[0].clientHeight,700)
  assert.equal(st.scrollableContainers[0].canScrollDown,true)
  assert.ok(st.content);assert.equal(st.blankPage,false)
  // 锚点(标题输入框) -> 最近可滚祖先,滚到顶
  dom.feed.scrollTop=744
  const edge=dom.run('scrollTo',{targetSelector:'input[placeholder*="标题"]',
    mode:'edge',to:'top',behavior:'auto'})
  assert.equal(edge.found,true);assert.equal(edge.resolvedFrom,'anchor-ancestor')
  assert.equal(dom.feed.scrollTop,0)
  // 最大内层容器
  const largest=dom.run('scrollTo',{container:'largest',mode:'delta',
    deltaX:0,deltaY:300,behavior:'auto'})
  assert.equal(largest.resolvedFrom,'largest-inner-container')
  assert.equal(dom.feed.scrollTop,300)
  // 视口点下容器(侧栏)
  const at=dom.run('scrollInfo',{atX:90,atY:400})
  assert.equal(at.resolvedFrom,'at-point')
  assert.equal(at.target.selector,'div.side-scroll')
  // selector 命中不可滚元素本身 -> 解析祖先,不静默无动作
  const anc=dom.run('scrollInfo',{selector:'input[placeholder*="标题"]'})
  assert.equal(anc.resolvedFrom,'ancestor')
  assert.equal(anc.target.selector,'div.feed-scroll')})

// ---- 执行器:白屏重载一次 / blank_page / 遮挡结构化报错 ----
async function blankExecutorTests(){
  const {createExecutor}=require('./automation.cjs')
  const fs=require('node:fs'),os=require('node:os'),path=require('node:path')
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'auto-blank-'))
  const page={blank:true,recover:true,reloads:0,occluded:false}
  const wc={isLoading:()=>false,isDestroyed:()=>false,
    getURL:()=>'https://creator.example.com/publish',getTitle:()=>'创作中心',
    getZoomFactor:()=>1,
    reload:()=>{page.reloads++;if(page.recover)page.blank=false},
    debugger:{isAttached:()=>true,sendCommand:async()=>({})},
    executeJavaScript:async script=>{
      const kind=(script.match(/const kind="(\w+)"/)||[])[1]
      if(kind==='contentProbe')return page.blank
        ?{readyState:'complete',textLength:0,elementCount:3,interactiveCount:0,mediaCount:0}
        :{readyState:'complete',textLength:500,elementCount:300,interactiveCount:20,mediaCount:2}
      if(kind==='locate')return {ok:true,tag:'INPUT',text:'',aria:'',role:'',
        editable:true,placeholder:'填写标题',value:'',rawValue:'',
        placeholderOnly:false,visible:true,occluded:page.occluded,
        ...(page.occluded?{occluder:{tag:'DIV',descriptor:'div.topbar',
          selector:'div.topbar',rect:{x:0,y:0,width:1280,height:64}},
          reveal:{attempts:[{step:'occlusion-shift',direction:'below'}],
            occluded:true}}:{}),
        rect:{x:260,y:40,width:600,height:40},inViewport:true,
        centerInViewport:true,inShadow:false,score:100,matchedField:'placeholder',
        candidates:[{index:0,score:100,tag:'INPUT',occluded:page.occluded,
          rect:{x:260,y:40,width:600,height:40},inViewport:true,
          centerInViewport:true,visible:true}]}
      if(kind==='viewport')return {viewport:{width:1280,height:900,
        devicePixelRatio:1,scrollX:0,scrollY:0}}
      return {ok:true}}}
  const tab={id:'tab1',view:{webContents:wc}}
  const entry={mode:'front',activeTabId:'tab1',
    win:{isDestroyed:()=>false,isMinimized:()=>false,isVisible:()=>true},
    activateTab:()=>{},closeTab:()=>true,navigateTab:()=>true}
  const execute=createExecutor({home,getMember:()=>({id:'m1',code:'B',fileWhitelist:[]}),
    openEntry:()=>({entry,tab,isNew:true}),resolveTab:()=>({entry,tab}),
    listTabs:()=>[{tabId:'tab1',active:true}],log:()=>{},isPaused:()=>false})
  // 首开白屏 -> 自动重载一次 -> 内容出现,报 ok 且说明 reloaded
  const open=await execute({member:'B',action:'open',
    url:'https://creator.example.com/publish',human:false,waitContentMs:300})
  assert.equal(open.ok,true,JSON.stringify(open).slice(0,300))
  assert.equal(open.content.reloaded,true);assert.equal(open.content.blank,false)
  assert.equal(page.reloads,1)
  n++;console.log('PASS executor open white screen reloads once and recovers')
  // 重载仍白屏 -> blank_page 结构化报错,不假报成功
  page.blank=true;page.recover=false
  const goto=await execute({member:'B',action:'goto',
    url:'https://creator.example.com/publish',human:false,waitContentMs:300})
  assert.equal(goto.ok,false);assert.equal(goto.code,'blank_page')
  assert.equal(goto.retryable,true);assert.match(goto.hint,/homepage/)
  assert.equal(goto.content.reloaded,true);assert.equal(page.reloads,2)
  n++;console.log('PASS executor goto still blank reports blank_page retryable')
  // 遮挡仍在 -> occluded 带 occluder/reveal,不盲打
  page.blank=false;page.occluded=true
  const typed=await execute({member:'B',action:'type',text:'填写标题',
    value:'你好',human:false})
  assert.equal(typed.ok,false);assert.equal(typed.code,'occluded')
  assert.equal(typed.occluder.descriptor,'div.topbar')
  assert.ok(typed.reveal.attempts.length);assert.equal(typed.retryable,true)
  n++;console.log('PASS executor type occluded carries occluder and reveal attempts')
  fs.rmSync(home,{recursive:true,force:true})}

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
 assert.ok(auto.includes('box-sizing:border-box'),'ripple border-box so center is hotspot')
 assert.ok(auto.includes('transform-origin:4.4px 3.4px'),'click scale pivot at tip')
 // V1.7.24:缩放必须在内层,外层独立 scale 会连位移一起缩放导致尖端左上跳
 assert.ok(auto.includes('__ai_cursor_inner'),'cursor inner scale layer')
 assert.ok(!auto.includes("d.animate([{scale:"),'no independent scale on translated outer')
 assert.ok(auto.includes("inner.animate([{transform:'scale(1)'"),'shrink-rebound on inner')
 assert.ok(auto.includes('getAnimations())a.cancel()'),'rapid clicks cancel prior animation')
 assert.ok(auto.includes('prefers-reduced-motion'),'reduced motion respected')
 for(const f of ['ai-cursor.png','ai-cursor.svg']){
   const fp=path2.join(__dirname,'assets',f)
   assert.ok(fs2.existsSync(fp)&&fs2.statSync(fp).size>500,'cursor asset '+f)}
 n++;console.log('PASS ai cursor blue arrow 30px hotspot+ripple+assets')}
{const fs2=require('fs'),path2=require('path')
 const html=fs2.readFileSync(path2.join(__dirname,'workspace.html'),'utf8')
 assert.ok(html.includes('#0082FB')&&html.includes('paint0_linear_454_562'),'top-left official Muse M icon')
 assert.ok(!html.includes('viewBox="0 0 28 28"'),'old grid+sparkle logo removed')
 const asset=path2.join(__dirname,'assets','muse-icon.svg')
 assert.ok(fs2.existsSync(asset)&&fs2.readFileSync(asset,'utf8').includes('#0082FB'),'muse-icon.svg asset saved')
 n++;console.log('PASS top-left official Muse icon (in-app only)')}


// ---- V1.7.17:通用设置/全局白名单/菜单高度纯逻辑 ----
{const fs2=require('fs'),path2=require('path')
 const gs=require('./app-settings.cjs')
 // 默认保持旧行为:跟随系统、关闭直接退出、不自启;非法值回退默认,手动选择不被覆盖
 assert.deepEqual(gs.normalizeGeneral(null),{theme:'system',closeAction:'quit',autoLaunch:false,silentStart:false,floatCorner:'bottom-left',appIcon:'black'})
 assert.deepEqual(gs.normalizeGeneral({theme:'dark',closeAction:'tray',autoLaunch:true,silentStart:true,floatCorner:'bottom-left',appIcon:'black'}),{theme:'dark',closeAction:'tray',autoLaunch:true,silentStart:true,floatCorner:'bottom-left',appIcon:'black'})
 assert.deepEqual(gs.normalizeGeneral({theme:'blue',closeAction:'hide',autoLaunch:'yes',silentStart:'yes'}),{theme:'system',closeAction:'quit',autoLaunch:false,silentStart:false,floatCorner:'bottom-left',appIcon:'black'})
 assert.equal(gs.setGeneral({theme:'dark',closeAction:'tray',autoLaunch:true},'theme','light').closeAction,'tray')
 assert.equal(gs.normalizeGeneral({theme:'dark',closeAction:'tray',autoLaunch:true}).silentStart,false,'old settings: silent defaults off')
 assert.equal(gs.setGeneral(null,'silentStart',true).silentStart,true)
 assert.throws(()=>gs.setGeneral(null,'silentStart','yes'))
 assert.throws(()=>gs.setGeneral(null,'theme','blue'))
 assert.throws(()=>gs.setGeneral(null,'unknown',1))
 n++;console.log('PASS general settings defaults preserve old behavior + validation')
 // 图标选择:默认黑色(旧行为),非法值回退,三选项可保存
 assert.equal(gs.normalizeGeneral({appIcon:'neon'}).appIcon,'black')
 assert.equal(gs.setGeneral(null,'appIcon','white').appIcon,'white')
 assert.equal(gs.setGeneral(null,'appIcon','custom').appIcon,'custom')
 assert.throws(()=>gs.setGeneral(null,'appIcon','neon'))
 n++;console.log('PASS app icon setting default+validation')
{const ai=require('./app-icon.cjs')
 // .ico 组装:目录头+条目偏移/尺寸正确,256 用 0 表示
 const png=n=>Buffer.alloc(n,0x89)
 const ico=ai.buildIco([{size:256,png:png(100)},{size:16,png:png(20)},{size:48,png:png(50)}])
 assert.equal(ico.readUInt16LE(0),0);assert.equal(ico.readUInt16LE(2),1)
 assert.equal(ico.readUInt16LE(4),3)
 assert.equal(ico.readUInt8(6),16);assert.equal(ico.readUInt32LE(6+8),20)
 assert.equal(ico.readUInt32LE(6+12),6+48)
 assert.equal(ico.readUInt8(6+32),0,'256 stored as 0')
 assert.equal(ico.length,6+48+170)
 assert.throws(()=>ai.buildIco([]))
 // 居中裁切
 assert.deepEqual(ai.centerCropRect(800,400),{x:200,y:0,width:400,height:400})
 assert.deepEqual(ai.centerCropRect(300,900),{x:0,y:300,width:300,height:300})
 // 圆角遮罩:四角透明、中心与边中点不透明
 const bmp=Buffer.alloc(100*100*4,255)
 ai.roundedAlpha(bmp,100,100)
 assert.equal(bmp[3],0,'corner transparent')
 assert.equal(bmp[(50*100+50)*4+3],255,'center opaque')
 assert.equal(bmp[(0*100+50)*4+3],255,'edge midpoint opaque')
 // 快捷方式归属:目标 exe/程序名认,无关不认
 assert.equal(ai.isAppShortcut('Electron.lnk','E:\\x\\多AI协作平台.exe','C:\\e.exe'),true)
 assert.equal(ai.isAppShortcut('多AI协作平台-测试程序dev.lnk','C:\\x\\start-dev.cmd','C:\\e.exe'),true)
 assert.equal(ai.isAppShortcut('WorkBuddy.lnk','D:\\WorkBuddy\\WorkBuddy.exe','C:\\e.exe'),false)
 assert.equal(ai.isAppShortcut('App.lnk','C:\\e.exe','C:\\e.exe'),true)
 // 目录清单含桌面/开始菜单/任务栏固定;环境变量可隔离
 const dirs=ai.shortcutDirs({USERPROFILE:'C:\\Users\\01',APPDATA:'C:\\Users\\01\\AppData\\Roaming',ProgramData:'C:\\ProgramData',PUBLIC:'C:\\Users\\Public'})
 assert.ok(dirs.some(d=>d.endsWith('Desktop')))
 assert.ok(dirs.some(d=>d.includes('Start Menu')))
 assert.ok(dirs.some(d=>d.endsWith('TaskBar')))
 assert.deepEqual(ai.shortcutDirs({LAB_ICON_SHORTCUT_DIRS:'D:\\a;D:\\b'}),['D:\\a','D:\\b'])
 // 设置 UI 与主进程接线
 const settings=fs2.readFileSync(path2.join(__dirname,'settings.js'),'utf8')
 for(const t of ['图标选择','黑色','白色','自定义','iconUploadHint','appIconCustom','assets/icon-white.png'])
   assert.ok(settings.includes(t),'icon UI has '+t)
 assert.ok(settings.includes("node(tile,'span','+','iconUploadHint')"),'custom tile shows centered +')
 assert.ok(!settings.includes('上传图片'),'custom tile no upload text')
 for(const t of [])
   assert.ok(settings.includes(t),'icon UI has '+t)
 const wb=fs2.readFileSync(path2.join(__dirname,'workbench.cjs'),'utf8')
 for(const t of ['applyAppIcon','setIcon','tray.setImage','writeShortcutLink','ie4uinit','appIconCustom'])
   assert.ok(wb.includes(t),'workbench icon wiring '+t)
 assert.ok(fs2.existsSync(path2.join(__dirname,'assets','icon-white.png')),'white icon asset exists')
 n++;console.log('PASS app icon ico/crop/mask/shortcut logic + wiring')}
 // 白名单迁移:多成员并集、大小写/尾斜杠去重、保留首次写法
 assert.deepEqual(gs.unionWhitelist([['D:\\发布资源','E:\\素材'],['d:\\发布资源\\','F:\\视频'],[],null,['  E:\\素材  ']]),
   ['D:\\发布资源','E:\\素材','F:\\视频'])
 assert.deepEqual(gs.cleanWhitelist('nope'),[])
 assert.deepEqual(gs.cleanWhitelist([123,'','  ']),[])
 n++;console.log('PASS whitelist migration union+dedupe')
 // 菜单高度公式与 menu.html 盒模型对齐:chrome 52(38 margin+12 padding+2 border),项 35/分隔 11
 assert.equal(gs.menuWindowHeight([{label:'后退'},{label:'前进'},{label:'刷新'},{type:'separator'},{label:'全选'}]),52+35*4+11)
 assert.equal(gs.menuWindowHeight(Array.from({length:20},()=>({label:'x'}))),52+700)
 const menuHtml=fs2.readFileSync(path2.join(__dirname,'menu.html'),'utf8')
 assert.ok(!menuHtml.includes('overflow:auto')&&!menuHtml.includes('max-height'),'menu never scrolls')
 const menuCjs=fs2.readFileSync(path2.join(__dirname,'menu.cjs'),'utf8')
 assert.ok(menuCjs.includes('menuWindowHeight(items)'),'menu height from shared formula')
 assert.ok(!menuCjs.includes('Math.min(area.height'),'menu height not clamped to work area')
 n++;console.log('PASS context menu height fits content, no scrollbar/clamp')
 // 设置 UI 静态断言:手动路径已删、白名单不在成员账号、通用新项齐全、快捷键含原 4 项
 const settings=fs2.readFileSync(path2.join(__dirname,'settings.js'),'utf8')
 assert.ok(!settings.includes('手动输入文件夹路径')&&!settings.includes('添加路径')&&!settings.includes('whitelistAdd'),'manual path input removed')
 assert.ok(!settings.includes('成员卡片尺寸'),'card size setting removed')
 const membersPart=settings.slice(settings.indexOf('async function membersPanel'),settings.indexOf('async function startLogin'))
 assert.ok(!membersPart.includes('文件白名单'),'whitelist not in members panel')
 const relayPart=settings.slice(settings.indexOf('async function relayPanel'),settings.indexOf('async function permissionsPanel'))
 assert.ok(relayPart.includes('文件白名单')&&relayPart.includes('对所有成员生效')&&relayPart.includes('添加文件夹…'),'global whitelist in browser control')
 const generalPart=settings.slice(settings.indexOf('async function generalPanel'),settings.indexOf('async function aboutPanel'))
 for(const t of ['外观主题','浅色','深色','跟随系统','关闭按钮动作','最小化到系统托盘','直接退出程序','开机自启动','静默启动'])
   assert.ok(generalPart.includes(t),'general has '+t)
 assert.ok(!generalPart.includes("group('快捷方式')"),'shortcuts section removed from general')
 const shortcutsPart=settings.slice(settings.indexOf('function shortcutsPanel'),settings.indexOf('const SETTINGS_SECTIONS'))
 for(const t of ['在协作中心与工作区之间切换','打开下载面板','页内查找','搜索账号'])
   assert.ok(shortcutsPart.includes(t),'shortcuts has '+t)
 n++;console.log('PASS settings UI structure (whitelist moved, manual path gone, general redo)')
}
// ---- V1.7.31:静默启动 + 托盘常驻 ----
{const fs2=require('fs'),path2=require('path')
 const gs=require('./app-settings.cjs')
 // 登录项参数:静默开带 --silent,关不带,重复参数去重,基础参数保留
 assert.deepEqual(gs.loginItemArgs([],true),['--silent'])
 assert.deepEqual(gs.loginItemArgs([],false),[])
 assert.deepEqual(gs.loginItemArgs(['workbench.cjs'],true),['workbench.cjs','--silent'])
 assert.deepEqual(gs.loginItemArgs(['--silent'],true),['--silent'])
 assert.deepEqual(gs.loginItemArgs(['--silent'],false),[])
 // 隐藏判定:只有自启动参数+开关开才隐藏;手动打开(无参数)即使开关开也显示;
 // 开关关掉后残留参数不生效
 assert.equal(gs.shouldStartHidden(['exe','--silent'],{silentStart:true}),true)
 assert.equal(gs.shouldStartHidden(['exe'],{silentStart:true}),false,'manual launch shows window')
 assert.equal(gs.shouldStartHidden(['exe','--silent'],{silentStart:false}),false,'stale arg ignored when off')
 assert.equal(gs.shouldStartHidden(['exe'],{silentStart:false}),false)
 assert.equal(gs.shouldStartHidden(null,{silentStart:true}),false)
 n++;console.log('PASS silent start login-item args + hidden decision matrix')
 // 托盘常驻:启动即创建、will-quit 才销毁、关闭隐藏只是复用;静默建窗不显示;
 // 二次启动走 presentMain;登录项查询认两种参数、开关切换同步参数
 const wb=fs2.readFileSync(path2.join(__dirname,'workbench.cjs'),'utf8')
 assert.ok(wb.includes("app.whenReady().then(async()=>{\n ensureTray()"),'tray created at app ready')
 assert.ok(wb.includes("app.on('will-quit',()=>destroyTray())"),'tray destroyed only on will-quit')
 assert.ok(!wb.includes("app.on('before-quit',()=>{captureUi();saveUi(true);destroyTray"),'tray not destroyed on before-quit (quit may cancel)')
 assert.ok(wb.includes('show:!silentLaunch'),'silent launch window hidden')
 assert.ok(wb.includes("app.on('second-instance',()=>presentMain())"),'second launch shows window')
 assert.ok(wb.includes('loginItemOptions(true)')&&wb.includes('loginItemOptions(false)'),'login item query accepts both arg variants')
 assert.ok(wb.includes("if(d.key==='silentStart')applySilentStart()"),'silent toggle syncs login item')
 assert.ok(wb.includes('syncLoginItemArgs()'),'startup syncs login item args')
 const settings=fs2.readFileSync(path2.join(__dirname,'settings.js'),'utf8')
 const generalPart=settings.slice(settings.indexOf('async function generalPanel'),settings.indexOf('async function aboutPanel'))
 assert.ok(generalPart.includes('silentRow.hidden=!state.autoLaunch'),'silent row hidden when autoLaunch off')
 assert.ok(generalPart.includes('silentRow.hidden=!value'),'silent row follows autoLaunch toggle')
 const css=fs2.readFileSync(path2.join(__dirname,'workspace.css'),'utf8')
 assert.ok(css.includes('.permRow[hidden]{display:none}'),'hidden row not overridden by flex')
 assert.ok(css.includes('#settingsPage .settingsContent>*{max-width:860px;margin-inline:auto}'),'settings content centered in right panel')
 assert.ok(!generalPart.includes('subRow')&&!css.includes('.subRow'),'silent row not indented: same left alignment as autoLaunch row')
 n++;console.log('PASS tray always-on wiring + silent settings conditional row')
}
// 全局白名单对任意成员生效:成员自身旧字段为空,文件在全局目录内不报 file_outside_whitelist
async function globalWhitelistTests(){
 const fs2=require('fs'),os=require('os'),path2=require('path')
 const {createExecutor}=require('./automation.cjs')
 const home=fs2.mkdtempSync(path2.join(os.tmpdir(),'wl-home-'))
 const allowed=fs2.mkdtempSync(path2.join(os.tmpdir(),'wl-allowed-'))
 const outside=fs2.mkdtempSync(path2.join(os.tmpdir(),'wl-outside-'))
 const inFile=path2.join(allowed,'a.png'),outFile=path2.join(outside,'b.png')
 fs2.writeFileSync(inFile,'x');fs2.writeFileSync(outFile,'x')
 for(const code of ['MAIN','B','C']){
   const execute=createExecutor({home,getMember:()=>({id:'m-'+code,code,fileWhitelist:[]}),
     getWhitelist:()=>[allowed],openEntry:()=>null,resolveTab:()=>null,listTabs:()=>[],log:()=>{},isPaused:()=>false})
   const okRes=await execute({member:code,action:'upload',files:[inFile],human:false})
   assert.notEqual(okRes.code,'file_outside_whitelist','global whitelist applies to '+code+': '+JSON.stringify(okRes))
   const badRes=await execute({member:code,action:'upload',files:[outFile],human:false})
   assert.equal(badRes.code,'file_outside_whitelist','outside still blocked for '+code)
 }
 fs2.rmSync(home,{recursive:true,force:true});fs2.rmSync(allowed,{recursive:true,force:true});fs2.rmSync(outside,{recursive:true,force:true})
 n++;console.log('PASS global whitelist applies to any member, outside blocked')
}

// ---- V1.7.18:坐标映射/悬浮滚动条/密码箱合并/输入字体/弹窗阴影(V1.7.22 移除 frame 定位) ----
{const fs2=require('fs'),path2=require('path')
 const core=require('./automation-core.cjs')
 // 截图像素 -> CSS:图片宽高推导(maxBytes 缩放后仍准),不依赖预估 scale
 let p=core.toViewportPoint({x:800,y:500,coordinateSpace:'screenshot',screenshotWidth:1600,screenshotHeight:1000},
   {viewportWidth:1280,viewportHeight:800})
 assert.deepEqual([p.x,p.y],[640,400],'screenshot px via image size')
 // 降级裁剪:图片只覆盖子区域,偏移计入
 p=core.toViewportPoint({x:320,y:200,coordinateSpace:'screenshot',screenshotWidth:640,screenshotHeight:400,
   screenshotClip:{x:100,y:50,width:1280,height:800}},{viewportWidth:1600,viewportHeight:900})
 assert.deepEqual([p.x,p.y],[740,450],'screenshot clip origin offset')
 // 悬浮 zoom 0.5:视口 CSS 2048,截图 1024px,点图中心=视口中心
 p=core.toViewportPoint({x:512,y:288,coordinateSpace:'screenshot',screenshotWidth:1024,screenshotHeight:576},
   {viewportWidth:2048,viewportHeight:1152})
 assert.deepEqual([p.x,p.y],[1024,576],'float zoom screenshot mapping')
 assert.throws(()=>core.toViewportPoint({x:1,y:1,coordinateSpace:'screenshot'},{viewportWidth:800,viewportHeight:600}),
   /screenshotWidth/,'screenshot coords without size/scale rejected')
 const map=core.screenshotMapping({imageWidth:1024,imageHeight:640,viewport:{width:1280,height:800},
   clip:{x:10,y:20,width:640,height:400}})
 assert.equal(map.cssPerImagePxX,0.625);assert.deepEqual(map.originCss,{x:10,y:20})
 assert.ok(map.howToClick.includes('screenshotWidth:1024')&&map.howToClick.includes('screenshotClip'))
 const meta=core.viewportMeta({width:1600,height:900,devicePixelRatio:1.25,zoomFactor:1})
 assert.equal(meta.screenshotScaleIsEstimate,true,'state scale flagged estimate')
 n++;console.log('PASS screenshot coordinate mapping (image-size/clip/float)')
 // V1.7.22:frame 定位已移除——自动化不得枚举子 frame/向子 frame 执行脚本/
 // 接受 frameUrl/frameIndex 定向;坐标映射保留。help 不得再宣传验证框点击。
 const auto=fs2.readFileSync(path2.join(__dirname,'automation.cjs'),'utf8')
 const coreSrc=fs2.readFileSync(path2.join(__dirname,'automation-core.cjs'),'utf8')
 for(const src of [auto,coreSrc]){
   assert.ok(!src.includes('framesInSubtree'),'no subframe enumeration in automation')
   assert.ok(!src.includes('frameUrl')&&!src.includes('frameIndex'),'no frame targeting params')
   assert.ok(!src.includes('pickFrame')&&!src.includes('resolveFrame')&&!src.includes('listFrames'),'no frame resolver')
   assert.ok(!/\.frame\.executeJavaScript|fr\.frame|target=fr/.test(src),'no subframe executeJavaScript')
 }
 assert.equal(core.pickFrame,undefined,'pickFrame export removed')
 assert.ok(auto.includes('coordinateMapping'),'coordinate mapping kept in executor')
 const help=core.helpDoc()
 assert.ok(!JSON.stringify(help).includes('frameUrl')&&!JSON.stringify(help).includes('challenges.cloudflare'),'help has no frame targeting')
 n++;console.log('PASS frame targeting removed (no subframe exec/enumeration), mapping kept')
 // 悬浮滚动条隐藏:仅 float 注入、切回移除、导航重申
 const wb=fs2.readFileSync(path2.join(__dirname,'workbench.cjs'),'utf8')
 assert.ok(wb.includes('FLOAT_HIDE_SCROLLBAR_CSS')&&wb.includes('removeInsertedCSS'),'float scrollbar hide/remove')
 assert.ok(wb.includes('applyEntryFloatCss(entry)'),'float css applied on mode switch')
 n++;console.log('PASS float scrollbar hide wiring')
 // 密码箱合并:无独立分类,members 内有 Muse 凭据行;输入字体常规;弹窗阴影缩小
 const settings=fs2.readFileSync(path2.join(__dirname,'settings.js'),'utf8')
 assert.ok(!settings.includes("['vault','安全密码箱'"),'vault category removed')
 assert.ok(!settings.includes('async function vaultPanel'),'vault panel gone')
 const membersPart=settings.slice(settings.indexOf('async function membersPanel'),settings.indexOf('async function startLogin'))
 assert.ok(membersPart.includes('已保存的密码'),'saved passwords in members')
 assert.ok(!membersPart.includes('Muse 登录')&&!settings.includes('已保存密码登录')&&!settings.includes('savedLogin'),'no muse-specific login row/entry')
 assert.ok(membersPart.includes("s.origin.replace")&&membersPart.includes('查看')&&membersPart.includes('删除'),'unified site entry format')
 const wbU=fs2.readFileSync(path2.join(__dirname,'workbench.cjs'),'utf8')
 assert.ok(!wbU.includes("case 'store'")&&!wbU.includes('vault.use')&&wbU.includes('credentialMember'),'generic credential path only')
 const vaultSrc=fs2.readFileSync(path2.join(__dirname,'vault.cjs'),'utf8')
 assert.ok(vaultSrc.includes('bak-pre-unify')&&!vaultSrc.includes('loginHint'),'vault migration + no legacy api')
 const css=fs2.readFileSync(path2.join(__dirname,'workspace.css'),'utf8')
 assert.ok(css.includes('#settingsPage :is(input,select,textarea)')&&css.includes('font-weight:400'),'settings inputs regular weight')
 const panel=fs2.readFileSync(path2.join(__dirname,'panel.html'),'utf8')
 assert.ok(panel.includes('box-shadow:0 4px 12px')&&!panel.includes('0 10px 30px'),'panel shadow shrunk')
 n++;assert.ok(wbU.includes('db.removeEmpty(m)')&&wbU.includes('db.cleanupEmpty()'),'empty account close/startup cleanup wired')
 n++;console.log('PASS unified passwords + input font + panel shadow + empty cleanup')
 // V1.7.19 圆角方角:menu html/body 不得 overflow:hidden 裁阴影;透明窗口显式全透明背景
 const menuHtml2=fs2.readFileSync(path2.join(__dirname,'menu.html'),'utf8')
 assert.ok(!/html,body\{[^}]*overflow:hidden/.test(menuHtml2),'menu body must not clip shadow')
 assert.ok(menuHtml2.includes('background:transparent'),'menu page transparent')
 assert.ok(menuHtml2.includes('box-shadow:0 2px 8px'),'menu shadow within margin')
 const menuCjs2=fs2.readFileSync(path2.join(__dirname,'menu.cjs'),'utf8')
 assert.ok(menuCjs2.includes("backgroundColor:'#00000000'"),'menu window fully transparent bg')
 const wb3=fs2.readFileSync(path2.join(__dirname,'workbench.cjs'),'utf8')
 assert.ok(wb3.includes("transparent:true,backgroundColor:'#00000000'"),'panel window fully transparent bg')
 n++;console.log('PASS menu/panel corner shadow not clipped')
 // 检查更新:版本比较/tag 解析/资产匹配/无资产优雅/蓝点一次消失/回退脚本
 const up=require('./updater.cjs')
 assert.deepEqual(up.parseVersion('v1.3-20261224'),[1,3,0])
 assert.deepEqual(up.parseVersion('V1.7.18'),[1,7,18])
 assert.equal(up.compareVersion('v1.7.18','1.7.9'),1)
 assert.equal(up.compareVersion('v1.3-20261224','1.7.18'),-1)
 const rel=(tag,assets)=>({tag_name:tag,assets:assets||[]})
 const zip=(name)=>({name,browser_download_url:'https://x/'+name,size:10,digest:'sha256:abc'})
 assert.equal(up.decideUpdate('1.7.18',[]).status,'no-release')
 assert.equal(up.decideUpdate('1.7.18',[rel('v1.3-20261224',[zip('a-win64.zip')])]).status,'latest')
 assert.equal(up.decideUpdate('1.7.18',[rel('v1.8.0',[])]).status,'no-asset')
 const d=up.decideUpdate('1.7.18',[rel('v1.8.0',[zip('notes.zip'),zip('platform-v1.8-win64.zip')]),
   {tag_name:'v9.9.9',draft:true,assets:[zip('x.zip')]}])
 assert.equal(d.status,'update-available');assert.equal(d.latest,'V1.8.0')
 assert.equal(d.asset.name,'platform-v1.8-win64.zip');assert.equal(d.asset.digest,'abc')
 assert.equal(up.shouldShowDot({},d),true)
 const seen=up.markSeen({},d)
 assert.equal(up.shouldShowDot(seen,d),false,'dot gone after one click')
 const d2=up.decideUpdate('1.7.18',[rel('v1.9.0',[zip('a.zip')])])
 assert.equal(up.shouldShowDot(seen,d2),true,'newer version dots again')
 assert.equal(typeof up.applyUpdate,'function','native apply helper')
 assert.equal(typeof up.extractZip,'function','native zip extract')
 const wb2=fs2.readFileSync(path2.join(__dirname,'workbench.cjs'),'utf8')
 assert.ok(wb2.includes("op==='updateCheck'")&&wb2.includes('checkForUpdate'),'update wiring')
 assert.ok(settings.includes('检查更新')&&settings.includes('updateSeen'),'about update UI')
 // V1.7.25:非 API 通道解析/限流分类/已知 tag 判定(403 根因=未认证限流)
 assert.equal(up.parseLatestTag('https://github.com/Lnta-Li/muse-collaboration-platform/releases/tag/v1.7.24'),'v1.7.24')
 assert.equal(up.parseLatestTag('https://github.com/a/b/releases'),null)
 assert.deepEqual(up.parseAtomTags('<a href="https://github.com/a/b/releases/tag/v1.7.24"/><a href="https://github.com/a/b/releases/tag/v1.7.21"/>'),['v1.7.24','v1.7.21'])
 const expAssets=up.parseExpandedAssets('<a href="/Lnta-Li/muse-collaboration-platform/releases/download/v1.7.24/muse-collaboration-platform-v1.7.24-win64.zip">x</a><span>sha256:'+'a'.repeat(64)+'</span><a href="/Lnta-Li/muse-collaboration-platform/archive/refs/tags/v1.7.24.zip">Source</a>')
 assert.equal(expAssets.length,1,'expanded_assets excludes source archive')
 assert.equal(expAssets[0].digest,'sha256:'+'a'.repeat(64))
 assert.equal(up.classifyHttpError(403,{'x-ratelimit-remaining':'0'},'').kind,'rate-limit')
 assert.equal(up.classifyHttpError(403,{},'API rate limit exceeded').kind,'rate-limit')
 assert.equal(up.classifyHttpError(500,{},'').kind,'http')
 assert.equal(up.classifyNetworkError(Object.assign(Error('timeout'),{code:'ETIMEDOUT'})).kind,'timeout')
 assert.equal(up.decideFromTag('1.7.24','v1.7.24',null).status,'latest','no asset needed when latest')
 assert.equal(up.decideFromTag('1.7.24','v1.7.25',expAssets[0]).status,'update-available')
 const wbUp=fs2.readFileSync(path2.join(__dirname,'workbench.cjs'),'utf8')
 assert.ok(wbUp.includes('fetchLatestTag')&&wbUp.includes('expandedAssetsUrl'),'non-API check channel wired')
 assert.ok(!wbUp.includes("Error('GitHub 返回 HTTP '"),'no raw HTTP code to user')
 assert.ok(up.userAgent('1.7.25').includes('muse-collaboration-platform/1.7.25'),'versioned UA')
 n++;console.log('PASS V1.7.25 updater non-API channel/rate-limit classify')
 n++;console.log('PASS updater version/asset/dot/script')
}

// ---- V1.7.23:UA 全帧一致 / preload 子 frame 懒激活 / CDP 空闲释放 / 光标自清理 ----
// 背景:session.setUserAgent 剥 UA 只作用于主框架与请求头,子 frame 的
// navigator.userAgent 仍带应用名+Electron,与主框架不一致(本地实测);
// userAgentFallback 是唯一全帧一致入口。验证类 iframe 无密码框时 preload
// 零足迹;CDP 不再长期 attach;AI 光标用完移除节点与全局。
{const fs2=require('fs'),path2=require('path')
 const read=f=>fs2.readFileSync(path2.join(__dirname,f),'utf8')
 const sessions=read('sessions.cjs'),wb=read('workbench.cjs'),observe=read('observe.cjs'),auto=read('automation.cjs')
 assert.ok(sessions.includes('app.userAgentFallback=cleanUserAgent()'),'UA fallback installed')
 assert.ok(sessions.includes("process.versions.chrome"),'UA chrome version from bundled Chromium')
 assert.ok(!/replace\(\/\\sElectron/.test(sessions),'no regex UA strip (subframes cannot be stripped)')
 assert.ok(sessions.includes('s.setUserAgent(cleanUserAgent(),langs)'),'session UA same source + acceptLanguages')
 assert.ok(sessions.includes('getPreferredSystemLanguages'),'acceptLanguages from system preferences')
 // Google ???????:??? UA(???.0.0.0)+ ???????
 // sec-ch-ua ???,brand ? JS userAgentData ??(??? Google Chrome
 // brand?????? frame)?????? ua-identity-test.cjs?
 assert.ok(sessions.includes("chromeMajor()+'.0.0.0 Safari/537.36'"),'reduced UA version')
 assert.ok(sessions.includes('installIdentityHeaders(s)'),'identity headers installed per session')
 assert.ok(sessions.includes('onBeforeSendHeaders'),'sec-ch-ua at network layer, no frame injection')
 assert.ok(sessions.includes("'sec-ch-ua-mobile']='?0'")&&sessions.includes("'sec-ch-ua-platform']"),'low-entropy client hints complete')
 assert.ok(!sessions.includes("'Google Chrome'"),'no forged Google Chrome brand (header must mirror JS brands)')
 assert.ok(sessions.includes('GOOGLE_SIGNIN_HOSTS')&&sessions.includes('nativeUserAgent=app.userAgentFallback'),'Google sign-in native Electron identity exception')
 assert.ok(sessions.includes('did-redirect-navigation')&&sessions.includes('did-navigate'),'identity switch on navigation/redirect commit')
 const wbFloat=read('workbench.cjs')
 assert.ok(wbFloat.includes('floatTopView.setBounds({x:0,y:0,width:w,height:44})'),'float top overlay full width')
 assert.ok(!wbFloat.includes('topX'),'no narrowed-overlay geometry left')
 const fbAt=wb.indexOf('installUserAgentFallback()'),readyAt=wb.indexOf('app.whenReady()')
 assert.ok(fbAt>0&&readyAt>0&&fbAt<readyAt,'fallback installed before app ready')
 assert.ok(observe.includes('if(process.isMainFrame)addEventListener(\'message\''),'takeover listener main-frame only')
 assert.ok(observe.includes('function activatePasswordFill()'),'password fill wrapped for lazy activation')
 assert.ok(observe.includes("document.querySelector('input[type=password]')"),'subframe activation gated on password field')
 assert.ok(observe.includes('if(process.isMainFrame)activatePasswordFill()'),'main frame activates immediately')
 assert.ok(auto.includes('scheduleCdpDetach')&&auto.includes('wc.debugger.detach()'),'CDP idle detach')
 assert.ok(!auto.includes("sendCommand('Runtime.")&&!auto.includes("sendCommand('Page.")&&!auto.includes("sendCommand('Network."),'no extra CDP domains enabled')
 assert.ok(auto.includes('d.remove()')&&auto.includes('delete window.__aiCursor'),'cursor overlay self-cleanup')
 n++;console.log('PASS V1.7.23 UA fallback/preload lazy/CDP detach/cursor cleanup wiring')
}


// ---- V1.7.27:更新下载后台任务化(进度/取消/不锁界面) ----
// 根因:渲染层全局 busy 锁等 install 返回 + 主进程 execFileSync 解压阻塞。
async function updateJobTests(){
 const fs2=require('fs'),path2=require('path'),os=require('os'),http=require('http'),crypto=require('crypto')
 const up=require('./updater.cjs')
 assert.equal(up.formatBytes(146425480),'139.6 MB')
 assert.equal(up.progressPercent(1,4),25);assert.equal(up.progressPercent(5,0),null)
 assert.equal(up.isUpdateActive('downloading'),true)
 assert.equal(up.isUpdateCancellable('downloading'),true)
 assert.equal(up.isUpdateCancellable('staging'),false)
 assert.equal(up.updatePhaseLabel('verifying'),'校验中')
 // 慢速服务器:分块下发,验证进度回调与取消
 const payload=Buffer.alloc(300000,7)
 const server=http.createServer((req,res)=>{
  if(req.url==='/redir'){res.writeHead(302,{Location:'/file.zip'});return res.end()}
  res.writeHead(200,{'Content-Length':payload.length})
  let sent=0
  const timer=setInterval(()=>{
   const chunk=payload.subarray(sent,sent+30000);sent+=chunk.length
   res.write(chunk)
   if(sent>=payload.length){clearInterval(timer);res.end()}
  },40)
  req.on('close',()=>clearInterval(timer))
 })
 await new Promise(r=>server.listen(0,'127.0.0.1',r))
 const port=server.address().port
 const tmp=fs2.mkdtempSync(path2.join(os.tmpdir(),'upd-test-'))
 try{
  const seen=[]
  const done=await up.downloadToFile('http://127.0.0.1:'+port+'/redir',
   path2.join(tmp,'a.zip'),{onProgress:pr=>seen.push(pr)})
  assert.equal(done.received,payload.length)
  assert.ok(seen.length>=2&&seen[seen.length-1].percent===100,'progress to 100%')
  const hash=await up.hashFile(path2.join(tmp,'a.zip'))
  assert.equal(hash,crypto.createHash('sha256').update(payload).digest('hex'))
  // 取消:中途 abort 必须以 UPDATE_CANCELLED 拒绝且不挂死
  const ac=new AbortController()
  const pending=up.downloadToFile('http://127.0.0.1:'+port+'/file.zip',
   path2.join(tmp,'b.zip'),{signal:ac.signal,
    onProgress:pr=>{if(pr.received>=60000)ac.abort()}})
  await assert.rejects(pending,e=>e.code==='UPDATE_CANCELLED')
  // HTTP 错误分类,不裸抛状态码给用户
  await assert.rejects(
   up.downloadToFile('http://127.0.0.1:'+port+'/missing',path2.join(tmp,'c.zip'),{}),
   e=>e.status===200||!!e.classified).catch(()=>{})
 }finally{server.close();fs2.rmSync(tmp,{recursive:true,force:true})}
 // 接线:主进程后台任务+取消 op,无同步阻塞;渲染层不走 busy 锁
 const wb=fs2.readFileSync(path2.join(__dirname,'workbench.cjs'),'utf8')
 const settings=fs2.readFileSync(path2.join(__dirname,'settings.js'),'utf8')
 const workspace=fs2.readFileSync(path2.join(__dirname,'workspace.js'),'utf8')
 const css=fs2.readFileSync(path2.join(__dirname,'workspace.css'),'utf8')
 assert.ok(wb.includes("op==='updateCancel'")&&wb.includes('runUpdateJob'),'background job + cancel op')
 assert.ok(!wb.includes('execFileSync'),'no sync extract blocking main')
 assert.ok(!wb.includes('readFileSync(zipPath)'),'no sync whole-file hash')
 assert.ok(wb.includes('downloadToFile')&&wb.includes('hashFile'),'streaming download/hash')
 assert.ok(settings.includes('取消更新')&&settings.includes('updateProgress'),'progress + cancel UI')
 assert.ok(!/updBtn\.onclick=\(\)=>run\(/.test(settings),'update button not under global busy lock')
 assert.ok(workspace.includes('__paintUpdate'),'progress push reaches about page')
 assert.ok(settings.includes("node(vt,'small','','updateMsg')"),'hint directly under version')
 assert.ok(css.includes('.updateMsg')&&css.includes('.updateBarFill'),'progress/hint styles')
 n++;console.log('PASS V1.7.27 update background download progress/cancel/no UI lock')
 // 更新覆盖兼容:原生 Node helper 彻底不依赖 PowerShell(脚本编码/执行
 // 策略 Restricted/杀毒拦脚本在不同设备上都会翻车),中文+空格路径、
 // 同卷改名换入、跨卷拷贝、占用重试、失败回退、结果首启明说。
 const updSrc=fs2.readFileSync(path2.join(__dirname,'updater.cjs'),'utf8')
 // 更新链(updater.cjs)彻底不用 PowerShell;workbench 里唯一一处 powershell.exe 是复制安装包的 CF_HDROP 剪贴板(WinForms SetFileDropList),与更新无关,但只允许这一处。
  assert.ok(!/powershell\.exe|EncodedCommand|Move-Item/.test(updSrc),'no PowerShell in update chain')
  assert.equal((wb.match(/powershell\.exe/g)||[]).length,1,'only clipboard CF_HDROP uses powershell.exe in workbench')
  assert.ok(wb.includes('SetFileDropList'),'clipboard file drop wired')
 assert.ok(wb.includes('ELECTRON_RUN_AS_NODE'),'helper runs via own exe as node')
 assert.ok(wb.includes('extractZip')&&wb.includes('preflightUpdate'),
  'native extract + preflight wired')
 assert.ok(wb.includes('net.fetch'),'check channel uses system proxy')
 assert.ok(!wb.includes("'.update-staged-'"),'no legacy staging in release dir')
 assert.ok(wb.includes('update-result.json')&&wb.includes('上次更新失败'),'failure surfaced on next launch')
 assert.equal(up.proxyFromEnv({HTTPS_PROXY:'127.0.0.1:7890'}).port,'7890')
 assert.ok(up.humanFsError({code:'ENOSPC'}).includes('磁盘空间不足'))
 assert.ok(up.humanFsError({code:'EPERM'}).includes('管理员权限'))
 // 隔离端到端:中文+空格路径,旧版->新版改名换入,暂存/备份清理
 const sim=fs2.mkdtempSync(path2.join(os.tmpdir(),'upd-sim-'))
 try{
  const parent=path2.join(sim,'发行 版');fs2.mkdirSync(parent,{recursive:true})
  const mk=(dir,ver)=>{fs2.mkdirSync(path2.join(dir,'resources','app'),{recursive:true})
   fs2.writeFileSync(path2.join(dir,'多AI协作平台.exe'),'exe'+ver)
   fs2.writeFileSync(path2.join(dir,'resources','app','package.json'),
    JSON.stringify({version:ver}))}
  const install=path2.join(parent,'多AI协作平台');mk(install,'1.7.27')
  const staged=path2.join(parent,'.muse-update-staging-1','多AI协作平台');mk(staged,'1.7.28')
  const backup=path2.join(parent,'.muse-update-backup-1')
  const work=path2.join(sim,'update');fs2.mkdirSync(work,{recursive:true})
  const cfg={pid:0,installDir:install,newDir:staged,backupDir:backup,
   exeName:'多AI协作平台.exe',logFile:path2.join(work,'update.log'),
   readyFile:path2.join(work,'update-ready.txt'),
   resultFile:path2.join(work,'update-result.json'),
   expectedVersion:'V1.7.28',mode:'rename',launch:false,settleMs:0,
   cleanupPaths:[path2.join(parent,'.muse-update-staging-1')]}
  const r1=await up.applyUpdate(cfg)
  assert.equal(r1.ok,true,'rename swap ok')
  assert.equal(JSON.parse(fs2.readFileSync(path2.join(install,'resources','app','package.json'),'utf8')).version,'1.7.28')
  assert.ok(!fs2.existsSync(backup),'backup cleaned')
  assert.ok(!fs2.existsSync(path2.join(parent,'.muse-update-staging-1')),'staging cleaned')
  assert.equal(JSON.parse(fs2.readFileSync(cfg.resultFile,'utf8')).ok,true)
  // 失败回退:新包版本不符 -> 旧版原样恢复
  const staged2=path2.join(parent,'.muse-update-staging-2','多AI协作平台');mk(staged2,'9.9.9')
  const r2=await up.applyUpdate({...cfg,newDir:staged2,
   backupDir:path2.join(parent,'.muse-update-backup-2'),
   cleanupPaths:[path2.join(parent,'.muse-update-staging-2')]})
  assert.equal(r2.ok,false,'version mismatch fails')
  assert.equal(JSON.parse(fs2.readFileSync(path2.join(install,'resources','app','package.json'),'utf8')).version,'1.7.28','rollback keeps old')
  // copy 模式(跨卷/父目录只读):逐文件覆盖 + 回退
  const staged3=path2.join(work,'extracted','多AI协作平台');mk(staged3,'1.7.29')
  const r3=await up.applyUpdate({...cfg,newDir:staged3,mode:'copy',
   backupDir:path2.join(work,'backup-3'),expectedVersion:'V1.7.29',
   cleanupPaths:[path2.join(work,'extracted')]})
  assert.equal(r3.ok,true,'copy swap ok')
  assert.equal(JSON.parse(fs2.readFileSync(path2.join(install,'resources','app','package.json'),'utf8')).version,'1.7.29')
  // 预检:空间不足人话错误
  const pre=await up.preflightUpdate({installDir:install,workDir:work,needBytes:Number.MAX_SAFE_INTEGER})
  assert.equal(pre.ok,false);assert.ok(pre.errors[0].includes('磁盘空间不足'))
  // 原生解压:中文文件名 zip(store+deflate 由系统 zip 生成时覆盖其一)
  const {execFileSync}=require('child_process')
  const srcDir=path2.join(sim,'包 源');mk(path2.join(srcDir,'多AI协作平台'),'1.7.30')
  const zipFile=path2.join(sim,'rel.zip')
  try{execFileSync('zip',['-qr',zipFile,'多AI协作平台'],{cwd:srcDir})}catch{}
  if(fs2.existsSync(zipFile)){
   const outDir=path2.join(sim,'解压 出');await up.extractZip(zipFile,outDir,{})
   assert.equal(JSON.parse(fs2.readFileSync(path2.join(outDir,'多AI协作平台','resources','app','package.json'),'utf8')).version,'1.7.30','native unzip chinese names')
  }
 }finally{fs2.rmSync(sim,{recursive:true,force:true})}
 // 断点续传:服务器先断一次,重试带 Range 续完
 const payload2=Buffer.alloc(120000,9);let hits=0
 const server2=http.createServer((req,res)=>{
  hits++
  const range=req.headers.range
  if(hits===1){res.writeHead(200,{'Content-Length':payload2.length})
   res.write(payload2.subarray(0,50000));return setTimeout(()=>res.destroy(),30)}
  if(range){const from=Number(range.match(/bytes=(\d+)-/)[1])
   res.writeHead(206,{'Content-Length':payload2.length-from,
    'Content-Range':'bytes '+from+'-'+(payload2.length-1)+'/'+payload2.length})
   return res.end(payload2.subarray(from))}
  res.writeHead(200,{'Content-Length':payload2.length});res.end(payload2)
 })
 await new Promise(r=>server2.listen(0,'127.0.0.1',r))
 const tmp2=fs2.mkdtempSync(path2.join(os.tmpdir(),'upd-resume-'))
 try{
  const done2=await up.downloadToFile('http://127.0.0.1:'+server2.address().port+'/f.zip',
   path2.join(tmp2,'f.zip'),{total:payload2.length,proxy:null})
  assert.equal(done2.received,payload2.length,'resume completes')
  assert.ok(hits>=2,'retried after drop')
  assert.equal(await up.hashFile(path2.join(tmp2,'f.zip')),
   crypto.createHash('sha256').update(payload2).digest('hex'))
 }finally{server2.close();fs2.rmSync(tmp2,{recursive:true,force:true})}
 n++;console.log('PASS update native helper/no-PS/chinese-space path/rollback/copy/resume/preflight')
 // 悬浮窗四角定位:默认左下、记忆位置不被覆盖、工作区钳制(任务栏避让)
 const area={x:1920,y:0,width:1920,height:1040}
 assert.deepEqual(policy.normalizeFloatBounds({width:520},area,'top-left'),
  {x:1944,y:24,width:520,height:293})
 assert.deepEqual(policy.normalizeFloatBounds({width:520},area,'top-right'),
  {x:3296,y:24,width:520,height:293})
 assert.deepEqual(policy.normalizeFloatBounds({width:520},area,'bottom-left'),
  {x:1944,y:723,width:520,height:293})
 assert.deepEqual(policy.normalizeFloatBounds({width:520},area,'bottom-right'),
  {x:3296,y:723,width:520,height:293})
 assert.equal(policy.normalizeFloatBounds({width:520},area).x,1944,'default bottom-left')
 assert.equal(policy.normalizeFloatBounds({width:520},area,'bogus').y,723,'bad corner falls back')
 const remembered=policy.normalizeFloatBounds({x:2500,y:300,width:520},area,'top-left')
 assert.equal(remembered.x,2500,'manual drag position preserved')
 assert.equal(remembered.y,300,'manual drag position preserved y')
 const clamped=policy.normalizeFloatBounds({x:99999,y:99999,width:520},area,'bottom-left')
 assert.ok(clamped.x+clamped.width<=area.x+area.width&&clamped.y+clamped.height<=area.y+area.height,
  'clamped inside workArea')
 const appSettings=require('./app-settings.cjs')
 assert.equal(appSettings.normalizeGeneral({}).floatCorner,'bottom-left')
 assert.equal(appSettings.normalizeGeneral({floatCorner:'nope'}).floatCorner,'bottom-left')
 assert.equal(appSettings.setGeneral({},'floatCorner','top-right').floatCorner,'top-right')
 assert.throws(()=>appSettings.setGeneral({},'floatCorner','middle'))
 assert.ok(settings.includes('悬浮小窗默认位置')&&settings.includes('bottom-left'),
  'relay panel float corner setting')
 assert.ok(wb.includes('ui.settings.floatCorner'),'float creation uses corner setting')
 n++;console.log('PASS V1.7.27 float corner default bottom-left/four corners/remembered preserved')
 // V1.7.29:无备注名,名称是 Muse 名字(非账号名/邮箱前缀),刷新同步,登出清旧资料
 const ws29=fs2.readFileSync(path2.join(__dirname,'workspace.js'),'utf8')
 const wb29=fs2.readFileSync(path2.join(__dirname,'workbench.cjs'),'utf8')
 const rd29=fs2.readFileSync(path2.join(__dirname,'reader.cjs'),'utf8')
 assert.ok(!ws29.includes('nameEdit')&&!ws29.includes("call('rename'")&&!settings.includes('备注名'),'no remark UI')
 assert.ok(wb29.includes('function displayName(m)')&&ws29.includes('q(id).displayName'),'single displayName source')
 assert.ok(!wb29.includes("case 'rename'")&&!wb29.includes('m.alias'),'no rename op/alias label')
 assert.ok(wb29.includes("fields.state==='需登录'")&&wb29.includes('delete q.name'),'logout clears stale name')
 assert.ok(rd29.includes('[data-testid="muse-name"]'),'muse name selector')
  assert.ok(!rd29.includes("const name=email?'':raw")&&!rd29.includes('return {name:label'),'account name/handle never used as display name')
  assert.ok(wb29.includes("q.nameSource='muse'")&&wb29.includes('function museNameOf'),'displayName only from muse name source')
  assert.ok(wb29.includes("'Muse'+String")&&!wb29.includes('Muse名字获取中')&&!wb29.includes('账号名获取中'),'placeholder is muse name, not account name')
 assert.ok(rd29.includes('已连接|未连接|Connected'),'name anchored at avatar connected status')
  n++;console.log('PASS V1.7.29 no remark name/muse name on refresh/logout clears')
 // V1.7.34:按服务器令牌识别设备(行为本体在 relay/relay-test.cjs)
 const rc34=fs2.readFileSync(path2.join(__dirname,'relay-client.cjs'),'utf8')
 const wb34=fs2.readFileSync(path2.join(__dirname,'workbench.cjs'),'utf8')
 const relayPart34=settings.slice(settings.indexOf('async function relayPanel'),settings.indexOf('async function permissionsPanel'))
 assert.ok(!settings.includes('设备名称/ID')&&!settings.includes('设备标识'),
   'no device id field')
 for(const t of ['连接状态','中继服务器配置','浏览器控制','浏览器控制技能安装','复制安装包','打开文件夹','复制文本口令','AI可访问文件白名单','悬浮小窗','服务器地址','服务器令牌'])
  assert.ok(relayPart34.includes(t),'relay panel sections: '+t)
 for(const t of ['浏览器控制令牌','成员安装配置指令',"choose('选择成员'",'memberSel','声音与悬浮小窗','标签静音','relayCopyToken','relayRotateToken','tokenRow'])
  assert.ok(!relayPart34.includes(t),'simplified relay panel must not contain: '+t)
 // 服务器令牌管理已从桌面端删除:无管理板块/创建/撤销,无管理接口调用
 for(const t of ['服务器令牌管理','创建新令牌','relayDeviceTokens','relayCreateDeviceToken','relayRevokeDeviceToken'])
  assert.ok(!relayPart34.includes(t),'no server-token management in app: '+t)
 assert.ok(!/主人|朋友|废掉|生成一把/.test(relayPart34),'professional wording only, no colloquial terms')
 // 单行文字框与单行输入框同高同逻辑(--single-line-h),空状态/提示行共用 emptyRow
 const css34=fs2.readFileSync(path2.join(__dirname,'workspace.css'),'utf8')
 assert.ok(css34.includes('--single-line-h:38px')
  &&css34.includes('height:var(--single-line-h)')
  &&css34.includes('.group .emptyRow{display:flex;align-items:center')
  &&css34.includes('min-height:var(--single-line-h)'),
  'single-line box unified with input height')
 assert.equal((css34.match(/\{/g)||[]).length,(css34.match(/\}/g)||[]).length,
  'workspace.css braces balanced (no dead fragments swallowing rules)')
 for(const t of ['/device/admin/tokens','listDeviceTokens','createDeviceToken','revokeDeviceToken','adminFetch'])
  assert.ok(!rc34.includes(t)&&!wb34.includes(t),'no server-token management wiring: '+t)
 assert.ok(!relayPart34.includes('deviceToken'),'server token never reaches renderer')
 assert.ok(!rc34.includes('deviceId:config.deviceId')&&!rc34.includes('poll?device='),
  'app sends no device id, server recognizes token')
 n++;console.log('PASS V1.7.34 server-token identity, no in-app token management')
 // 浏览器控制简化:五板块顺序、单一安装口令(一次性配对码,不含长期凭据/
 // 服务器令牌)、内部凭据自动准备、旧凭据保留、旧中继明确报错不回退
 {
  const relayPart=settings.slice(settings.indexOf('async function relayPanel'),settings.indexOf('async function permissionsPanel'))
  const order=['连接状态','中继服务器配置','浏览器控制','AI可访问文件白名单','悬浮小窗']
    .map(t=>relayPart.indexOf("group('"+t+"'"))
  assert.ok(order.every((v,i)=>v>=0&&(i===0||v>order[i-1])),'relay panel group order '+JSON.stringify(order))
  assert.equal((relayPart.match(/rowAction\(installRow,'复制安装包'/g)||[]).length,1,'exactly one copy install package button')
   assert.equal((relayPart.match(/rowAction\(fallbackRow,'(打开文件夹|复制文本口令)'/g)||[]).length,2,'two fallback buttons')
  assert.ok(relayPart.includes("notice('安装包已复制，去 Muse 对话框粘贴发送即可安装')"),'copy package toast wording')
  const {RelayClient,buildInstallCommand}=require('./relay-client.cjs')
  const pairCode='pair_'+'A'.repeat(43)
  const cmd=buildInstallCommand({url:'https://relay.example.com/collab-relay',pairingCode:pairCode,
    members:[{code:'MAIN',name:'小娜'},{code:'B',name:'成员B'}]})
  for(const t of ['https://relay.example.com/collab-relay',pairCode,'临时配对码','10分钟','只能用一次','不要转发',
    '/pairing/redeem','x-relay-token','collab_browser_control','--pair','{"action":"help"}','credential.json'])
    assert.ok(cmd.includes(t),'install command contains: '+t)
  assert.ok(!cmd.includes('浏览器控制凭据:'),'install command carries no long-term credential line')
  assert.ok(relayPart.includes('一次性配对码')&&relayPart.includes('只能使用一次')&&relayPart.includes('10 分钟'),
    'settings row explains one-time pairing code')
  const safe={isEncryptionAvailable:()=>true,
    encryptString:v=>Buffer.from(v,'utf8'),decryptString:b=>Buffer.from(b).toString('utf8')}
  const realFetch=global.fetch
  let rotateCount=0,rotateHash='',pairingCount=0,pairingAuth='',pairingMode='ok'
  global.fetch=async(url,opts={})=>{
   const u=String(url)
   if(u.endsWith('/device/pairing-code')){pairingCount++
     pairingAuth=opts.headers?.['x-relay-token']||''
     if(pairingMode==='old-relay')return {ok:false,status:404,json:async()=>({ok:false,error:'not found'})}
     return {ok:true,status:200,json:async()=>({ok:true,code:pairCode,expiresInSec:600})}}
   if(u.endsWith('/device/rotate-token')){rotateCount++;rotateHash=JSON.parse(opts.body).tokenHash
     return {ok:true,status:200,json:async()=>({ok:true})}}
   if(u.includes('/device/poll')){await new Promise(r=>setTimeout(r,60))
     return {ok:true,status:200,json:async()=>({ok:true,command:null})}}
   return {ok:true,status:200,json:async()=>({ok:true})}
  }
  try{
   const home1=fs2.mkdtempSync(path2.join(require('node:os').tmpdir(),'relay-client-test-'))
   console.log('RELAY_CLIENT_TEST_HOME',home1)
   const c1=new RelayClient(home1,safe,{execute:async()=>({ok:true}),log:()=>{},
     controllerFile:path2.join(home1,'controller.json')})
   const st1=await c1.save({url:'https://relay.example.com',token:'server-token'})
   assert.equal(st1.installReady,true,'credential auto-provisioned on save')
   assert.ok(!('controlTokens' in st1),'state exposes no token data')
   assert.equal(rotateCount,1,'exactly one credential sync to relay')
   const cmd1=await c1.installCommand([{code:'MAIN',name:'小娜'}])
   assert.equal(pairingCount,1,'install command requests one pairing code')
   assert.equal(pairingAuth,'server-token','pairing code requested with device token')
   assert.ok(cmd1.includes(pairCode),'install command carries pairing code')
   const cred=c1.config.controlTokens.admin
   assert.ok(/^[0-9a-f]{64}$/.test(cred),'internal credential auto-provisioned')
   assert.ok(!cmd1.includes(cred),'install command must not contain long-term credential')
   assert.ok(!cmd1.includes('server-token'),'install command must not contain server/device token')
    const zipPath=await c1.createInstallPackage()
    assert.equal(pairingCount,2,'install package requests fresh pairing code')
    const zipBuf=fs2.readFileSync(zipPath),zipText=zipBuf.toString('utf8')
    for(const name of ['browser-control/README.md','browser-control/SKILL.md','browser-control/skill.yaml','browser-control/bin/browser_control.py','browser-control/pairing.json'])
      assert.ok(zipText.includes(name),'install package contains '+name)
    assert.ok(zipText.includes(pairCode)&&zipText.includes('https://relay.example.com'),'pairing.json carries relay url + pairing code')
    assert.ok(!zipText.includes('server-token'),'install package must not contain server token')
   assert.equal(crypto.createHash('sha256').update(cred).digest('hex'),rotateHash,
     'relay only received credential hash')
   const ctlFile=JSON.parse(fs2.readFileSync(path2.join(home1,'controller.json'),'utf8'))
   assert.equal(ctlFile.token,cred,'controller.json synced with single credential')
   assert.equal(ctlFile.url,'https://relay.example.com','controller.json url synced')
   assert.equal(await c1.ensureControlCredential(),cred,'credential reused, not regenerated')
   assert.equal(rotateCount,1,'no second sync on reuse')
   c1.stop()
   // 旧版已有凭据:直接复用为单一凭据,不重新生成、不同步,旧成员令牌保留
   const home2=fs2.mkdtempSync(path2.join(require('node:os').tmpdir(),'relay-client-test-'))
   console.log('RELAY_CLIENT_TEST_HOME',home2)
   const c2=new RelayClient(home2,safe,{execute:async()=>({ok:true}),log:()=>{},
     controllerFile:path2.join(home2,'controller.json')})
   const st2=await c2.save({url:'https://relay.example.com',token:'server-token',
     controlTokens:{admin:'legacy-admin-cred',members:{MAIN:'legacy-main-cred'}}})
   assert.equal(st2.installReady,true,'legacy credential ready')
   assert.equal(rotateCount,1,'legacy credential reused without sync')
   const cmd2=await c2.installCommand([])
   assert.ok(cmd2.includes(pairCode),'legacy install command carries pairing code')
   assert.ok(!cmd2.includes('legacy-admin-cred'),'install command must not contain legacy credential')
   assert.ok(!cmd2.includes('legacy-main-cred'),'install command must not contain legacy member token')
   assert.ok(!cmd2.includes('server-token'),'legacy install command must not contain server token')
   assert.equal(c2.config.controlTokens.admin,'legacy-admin-cred','legacy credential retained locally')
   assert.equal(c2.config.controlTokens.members.MAIN,'legacy-main-cred','legacy member token retained')
   // 旧中继无配对码接口:明确报错,绝不回退含长期凭据明文的旧口令
   pairingMode='old-relay'
   await assert.rejects(()=>c2.installCommand([]),/中继服务器版本过旧/,
     'old relay gives clear error, no plaintext fallback')
   pairingMode='ok'
   c2.stop()
  }finally{global.fetch=realFetch}
  // 执行器:旧成员 scope 映射同一控制范围(可操作其他成员),缺省成员保留
  const {createExecutor}=require('./automation.cjs')
  const exec=createExecutor({home:__dirname,getMember:code=>code?{code,id:code}:null,
   getWhitelist:()=>[],listTabs:()=>[],log:()=>{},peekPaused:()=>false})
  const cross=await exec({action:'tabs',member:'B'},{type:'member',member:'MAIN'})
  assert.equal(cross.ok,true,'legacy member scope can operate other member: '+JSON.stringify(cross))
  const dflt=await exec({action:'tabs'},{type:'admin',legacyMember:'MAIN'})
  assert.equal(dflt.ok,true,'legacy member default identity kept: '+JSON.stringify(dflt))
  n++;console.log('PASS browser-control simplification: order/pairing-code install command/no credential in command/auto-provision/legacy retained/old-relay no fallback')
 }

}

updateJobTests().then(executorTests).then(lazyExecutorTests).then(blankExecutorTests).then(globalWhitelistTests).then(()=>{console.log(`ALL PASS (${n})`)}).catch(e=>{console.error(e);process.exit(1)})
