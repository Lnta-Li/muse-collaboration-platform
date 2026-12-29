'use strict'
// 本地自动化接口:仅回环监听+令牌,供 Muse 经本机桥/内置中继操控成员内建浏览器。
// 真实输入路径(yo 2026-12-28 约定):元素定位只用于算坐标,点击/输入全部走
// 真实鼠标键盘事件(CDP Input 通道,isTrusted,不激活窗口抢用户焦点),禁止 DOM 直接赋值/execCommand
// 指令化完成输入。富文本框先真实点击聚焦,再真实键盘逐字输入或真实粘贴。
// 文件访问限全局文件白名单(对所有成员生效);发布/发送动作默认拦截,停在发布前等确认。
const http=require('node:http'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto')
const core=require('./automation-core.cjs')
const {parseScroll,pickCandidate,toViewportPoint,viewportMeta,timeoutBudget,TimeoutError,helpDoc,invalid,ACTIONS,
  scoreSubmitCandidate,judgeSendConfirmation,screenshotPlan,screenshotMaxBytes}=core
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
async function waitLoad(wc,timeout=20000,ctx){
  const t0=Date.now()
  const cap=ctx?Math.min(timeout,Math.max(0,ctx.deadline-Date.now())):timeout
  while(wc.isLoading()&&Date.now()-t0<cap){if(ctx)ctx.check('wait-load');await sleep(200)}
  await sleep(ctx?Math.min(300,Math.max(0,ctx.deadline-Date.now())):300)
  if(ctx)ctx.check('wait-load')
}
// 内容等待:waitLoad 只等 isLoading,SPA 白屏时 loading 已结束但 DOM 近空,
// 旧逻辑直接报 ok。导航后限量轮询 contentProbe,内容出现立即返回(正常页
// 只多一次探针),预算内仍空白才判白屏;探针失败/字段不全不判白屏不重载。
async function waitForContent(wc,ctx,budgetMs){
  const t0=Date.now();let probe=null,verdict={blank:false,unknown:true},attempts=0
  const cap=Math.max(0,Math.min(budgetMs,ctx?ctx.deadline-Date.now()-800:budgetMs))
  while(true){
    attempts++
    try{probe=await js(wc,pageScript('contentProbe',{}),ctx,'wait-content',3000)}
    catch{probe=null;break}
    verdict=core.judgeBlankPage(probe)
    if(verdict.unknown||!verdict.blank&&probe.readyState!=='loading')break
    if(Date.now()-t0>=cap)break
    await sleep(Math.min(350,Math.max(0,cap-(Date.now()-t0))))}
  return {blank:!!verdict.blank,unknown:!!verdict.unknown,reason:verdict.reason,
    waitedMs:Date.now()-t0,attempts,
    probe:probe?{readyState:probe.readyState,textLength:probe.textLength,
      elementCount:probe.elementCount,interactiveCount:probe.interactiveCount,
      mediaCount:probe.mediaCount,url:probe.url,title:probe.title}:null}
}
// 导航后内容确认:白屏自动重载一次再等,仍白屏由调用方报 blank_page。
// 总预算分层在操作预算(50s)与中继(60s)之下:首等 9s + 重载等待 7s。
async function navContent(wc,ctx,d,url){
  if(!url||!/^https?:\/\//i.test(String(url))||d.waitContent===false)return null
  const budget=Number.isFinite(+d.waitContentMs)
    ?Math.max(100,Math.min(20000,+d.waitContentMs)):9000
  const first=await waitForContent(wc,ctx,budget)
  if(!first.blank)return {...first,reloaded:false}
  if(d.reloadOnBlank===false||typeof wc.reload!=='function')
    return {...first,reloaded:false}
  try{wc.reload()}catch{return {...first,reloaded:false}}
  await waitLoad(wc,15000,ctx)
  const second=await waitForContent(wc,ctx,Math.min(7000,budget))
  return {...second,reloaded:true,firstWaitedMs:first.waitedMs,
    waitedMs:first.waitedMs+second.waitedMs}
}
const blankPageResult=(stage,content,meta)=>({ok:false,code:'blank_page',
  layer:'automation',stage,retryable:true,content,
  error:'page loaded but stayed blank (white screen): '+(content.reason||'near-empty DOM')
    +(content.reloaded?', still blank after one automatic reload':''),
  hint:'retry goto/open once; if it stays blank, open the site homepage first and enter '
    +'via its in-page entry (e.g. Xiaohongshu creator center via homepage publish entry), '
    +'or check login/network in the member tab; do not proceed to click/type on a blank page',
  ...meta})
// 页面脚本超时保护:单次 executeJavaScript 卡住(如重型站点)不拖满整条指令预算
async function js(wc,script,ctx,stage,capMs=10000){
  const budget=ctx?Math.min(capMs,Math.max(250,ctx.deadline-Date.now())):capMs
  let timer
  try{
    return await Promise.race([wc.executeJavaScript(script),
      new Promise((_,rej)=>{timer=setTimeout(()=>rej(new TimeoutError(ctx?.action||'',stage,ctx?Date.now()-ctx.started:budget,ctx?.timeoutMs||budget)),budget)})])
  }finally{clearTimeout(timer)}
}
// 页面侧只做定位与状态读取,不做输入动作。
// 性能:只查可交互元素选择器并限量扫描(含 open shadow),避免全 DOM 遍历+
// 逐元素 innerText 强制同步布局在抖音/X 这类重型页面上卡死。
function pageScript(kind,arg){
  return `(()=>{const arg=${JSON.stringify(arg)};
   const norm=s=>String(s||'').replace(/\\s+/g,' ').trim().toLowerCase();
   const normalizeText=norm;const SUBMIT_WORDS=${JSON.stringify(core.SUBMIT_WORDS)};
   const scoreSubmitCandidate=${core.scoreSubmitCandidate.toString()};
   const planReveal=${core.planReveal.toString()};
   const judgeBlankPage=${core.judgeBlankPage.toString()};
   const isScrollableMetrics=${core.isScrollableMetrics.toString()};
   const rankScrollableContainers=${core.rankScrollableContainers.toString()};
   const styleCache=new WeakMap();
   const styleOf=e=>{try{if(styleCache.has(e))return styleCache.get(e);
     const st=getComputedStyle(e);styleCache.set(e,st);return st}catch{return {}}};
   const rectOf=e=>{try{return e.getBoundingClientRect()}
     catch{return {x:0,y:0,width:0,height:0,left:0,top:0,right:0,bottom:0}}};
   const visBasic=e=>{try{const r=e.getBoundingClientRect();if(r.width<=0||r.height<=0)return false;
     const st=styleOf(e);return st.visibility!=='hidden'&&st.display!=='none'&&+st.opacity!==0}catch{return false}};
   const overlap=(a,b,pad)=>{const q=pad||0;
     return a.left-q<b.right&&a.right+q>b.left&&a.top-q<b.bottom&&a.bottom+q>b.top};
   const ownText=e=>String(e.textContent||'').replace(/\\s+/g,' ').trim();
   // 通用占位文字(评论/回复/消息类),不写死任何站点:点击激活型懒挂载评论框
   // 未点击时只是普通占位 div,靠占位文字/语义类名/role/cursor:text 识别。
   const PH_TEXT_RE=/(说点什么|说些什么|发[^，。]{0,6}评论|写[^，。]{0,6}评论|添加评论|留下[^，。]{0,6}评论|评论一下|写回复|回复一下|输入[^，。]{0,6}(评论|回复|消息|内容)|分享你的想法|聊聊你的看法|write a comment|add a comment|leave a comment|type a (message|comment|reply)|write a reply|add a reply)/i;
   const PH_GENERIC_RE=/^(请输入[^，。]{0,20}|搜索[^，。]{0,12}|search\\b[^，。]{0,20}|comment|reply)[.…·\\s]*$/i;
   const isPlaceholderText=t=>{const v=String(t||'').replace(/\\s+/g,' ').trim();
     return !!v&&v.length<=48&&(PH_TEXT_RE.test(v)||PH_GENERIC_RE.test(v))};
   const hintText=e=>{try{return [e.className&&e.className.baseVal!==undefined?e.className.baseVal:e.className,
     e.id,e.getAttribute&&e.getAttribute('data-testid'),e.getAttribute&&e.getAttribute('aria-label')]
     .filter(Boolean).join(' ').toLowerCase()}catch{return ''}};
   const SEMANTIC_HINT_RE=/(placeholder|comment[-_ ]?(input|box|editor|area)|input[-_ ]?(placeholder|box|area)|reply[-_ ]?(input|box|editor)|message[-_ ]?(input|box|editor)|rich[-_ ]?text|text[-_ ]?input|textbox|compose[-_ ]?(box|input|editor)|editor[-_ ]?(placeholder|input|box))/;
   const roleOf=e=>(e.getAttribute&&e.getAttribute('role'))||'';
   const isRealEditor=e=>!!(e.isContentEditable||e.tagName==='TEXTAREA'
     ||(e.tagName==='INPUT'&&!/^(hidden|button|submit|checkbox|radio|file|image|reset)$/i.test(e.getAttribute('type')||''))
     ||roleOf(e)==='textbox'||roleOf(e)==='searchbox');
   const EDITOR_DESC_SEL='textarea,input:not([type="hidden"]),[contenteditable]:not([contenteditable="false"]),[role="textbox"],[role="searchbox"]';
   const hasEditorDescendant=e=>{try{return !!(e.querySelector&&e.querySelector(EDITOR_DESC_SEL))}catch{return false}};
   // contenteditable 含 plaintext-only 等任意非 false 值(B站评论编辑器);
   // data-placeholder 容器在未聚焦时可能还不是可编辑元素,也要能定位到点击激活。
   const EDIT_SEL='textarea,input:not([type="hidden"]),[contenteditable]:not([contenteditable="false"]),[role="textbox"],[role="searchbox"],[data-placeholder],[aria-placeholder]';
   const SEL='button,a[href],input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="button"],[role="link"],[role="textbox"],[role="searchbox"],[role="combobox"],[role="tab"],[role="menuitem"],[role="checkbox"],[role="radio"],[role="switch"],[tabindex],[data-placeholder],[aria-placeholder]';
   // 全部 open shadow root(BFS,含嵌套):宿主扫描只读 shadowRoot 属性、不强制布局,
   // 上限放宽到 40000——旧上限 6000 按文档顺序截断,B站评论区宿主在页面后段
   // 根本轮不到遍历,这是评论框定位不到的主因。closed shadow 无法穿透,报错兜底。
   const allRoots=(start)=>{
     const roots=[];const seen=new Set();let scanned=0;
     const queue=[{root:start||document,depth:0}];let qi=0;
     while(qi<queue.length&&roots.length<2000){
       const {root,depth}=queue[qi++];
       if(!root||seen.has(root))continue;seen.add(root);roots.push(root);
       if(depth>10)continue;
       let hosts=[];try{hosts=root.querySelectorAll('*')}catch{}
       for(const e of hosts){if(scanned++>40000)break;
         if(e.shadowRoot&&!seen.has(e.shadowRoot))queue.push({root:e.shadowRoot,depth:depth+1});
         if(e.tagName==='SLOT'&&e.assignedElements){try{
           for(const a of e.assignedElements({flatten:true}))
             if(a.shadowRoot&&!seen.has(a.shadowRoot))queue.push({root:a.shadowRoot,depth:depth+1})}catch{}}}
     }
     return roots};
   const composedParent=e=>e.parentElement||((e.getRootNode&&e.getRootNode().host)||null);
   const composedAncestors=(e,limit)=>{const out=[];let cur=e;
     while(cur&&out.length<(limit||10)){cur=composedParent(cur);if(cur)out.push(cur)}return out};
   const isComposedAncestor=(a,e)=>{let cur=e;
     while(cur){if(cur===a)return true;cur=composedParent(cur)}return false};
   const deepFromPoint=(x,y)=>{let top=null;try{top=document.elementFromPoint(x,y)}catch{}
     let guard=0;
     while(top&&top.shadowRoot&&guard++<10){let inner=null;
       try{inner=top.shadowRoot.elementFromPoint(x,y)}catch{}
       if(!inner||inner===top)break;top=inner}
     return top};
   const deepQueryAll=(sel,startRoot)=>{
     const out=[];const seen=new Set();
     for(const root of allRoots(startRoot||document)){
       let els=[];try{els=root.querySelectorAll(sel)}catch{}
       for(const e of els)if(!seen.has(e)){seen.add(e);out.push(e)}}
     return out};
   // 元素描述符:给 agent 复用的 selector-ish 标识(id 优先,其次 tag+类名),
   // 不保证唯一,故同时带 rect/指标;scroll 可直接用其 selector 再定位。
   const descriptorOf=e=>{try{
     const cls=String(e.className&&e.className.baseVal!==undefined?e.className.baseVal:(e.className||''))
       .split(/\\s+/).filter(c=>/^[A-Za-z_][\\w-]*$/.test(c)).slice(0,2);
     const id=e.id&&/^[A-Za-z][\\w-]*$/.test(e.id)?e.id:'';
     const selector=id?'#'+id:((e.tagName||'div').toLowerCase()+(cls.length?'.'+cls.join('.'):''));
     return {tag:e.tagName||'',id:id||undefined,className:cls.join(' ')||undefined,
       role:roleOf(e)||undefined,selector,
       descriptor:selector}}catch{return {tag:'',selector:null,descriptor:'unknown'}}};
   const scrollMetricsOf=e=>{try{const st=styleOf(e);
     return {scrollTop:e.scrollTop||0,scrollLeft:e.scrollLeft||0,
       scrollHeight:e.scrollHeight||0,scrollWidth:e.scrollWidth||0,
       clientHeight:e.clientHeight||0,clientWidth:e.clientWidth||0,
       overflowY:st.overflowY||'',overflowX:st.overflowX||''}}catch{return null}};
   const isScrollableEl=e=>{try{
     if(!e||e===document.scrollingElement||e===document.documentElement||e===document.body)return false;
     const m=scrollMetricsOf(e);return !!m&&isScrollableMetrics(m)}catch{return false}};
   // 全部可滚祖先(内->外,穿 shadow):创作中心类页面整页不滚、内层容器滚,
   // 只滚窗口/只 scrollIntoView 一次都到不了标题位,必须逐层处理。
   const scrollableAncestors=e=>composedAncestors(e,40).filter(isScrollableEl);
   const clippingAncestor=(e,cx,cy)=>{
     for(const a of composedAncestors(e,40)){
       try{const st=styleOf(a);
         if(!['hidden','auto','scroll','overlay','clip'].includes(st.overflowY||'')
           &&!['hidden','auto','scroll','overlay','clip'].includes(st.overflowX||''))continue;
         const r=rectOf(a);
         if(r.width>0&&r.height>0&&(cx<r.left-1||cx>r.right+1||cy<r.top-1||cy>r.bottom+1))return a;
       }catch{}}
     return null};
   const hitTest=(e,phOverlay)=>{
     const eff=effectiveRect(e),r=eff.rect;
     const cx=r.x+r.width/2,cy=r.y+r.height/2;
     const centerInViewport=cx>=0&&cy>=0&&cx<innerWidth&&cy<innerHeight;
     let occluded=false,occluder=null;
     if(centerInViewport){const top=deepFromPoint(cx,cy);
       const topIsPlaceholder=!!(top&&(top===phOverlay||activatableOf(top)
         ||isPlaceholderText(ownText(top))));
       occluded=!!(top&&top!==e&&!topIsPlaceholder
         &&!isComposedAncestor(e,top)&&!isComposedAncestor(top,e));
       if(occluded){const orr=rectOf(top);
         occluder={...descriptorOf(top),text:ownText(top).slice(0,60),
           rect:{x:Math.round(orr.x),y:Math.round(orr.y),
             width:Math.round(orr.width),height:Math.round(orr.height)}}}}
     const clip=clippingAncestor(e,cx,cy);
     return {rect:r,center:{x:cx,y:cy},centerInViewport,occluded,occluder,
       clippedBy:clip?descriptorOf(clip):null}};
   // 把滚动增量分摊到可滚祖先(内层优先,尊重各自边界),余量给窗口。
   const applyScrollDelta=(e,dx,dy)=>{
     let rx=dx,ry=dy;const scrolled=[];
     for(const a of scrollableAncestors(e)){
       if(!rx&&!ry)break;
       const m=scrollMetricsOf(a);if(!m)continue;
       const ay=ry>0?Math.min(ry,Math.max(0,m.scrollHeight-m.clientHeight-m.scrollTop))
         :Math.max(ry,-m.scrollTop);
       const ax=rx>0?Math.min(rx,Math.max(0,m.scrollWidth-m.clientWidth-m.scrollLeft))
         :Math.max(rx,-m.scrollLeft);
       if(ax||ay){try{a.scrollTop=m.scrollTop+ay;a.scrollLeft=m.scrollLeft+ax}catch{}
         scrolled.push({...descriptorOf(a),deltaX:ax,deltaY:ay});rx-=ax;ry-=ay}}
     if(rx||ry){const bx=scrollX||0,by=scrollY||0;
       try{window.scrollBy(rx,ry)}catch{}
       const ax=(scrollX||0)-bx,ay=(scrollY||0)-by;
       if(ax||ay)scrolled.push({tag:'WINDOW',descriptor:'window',selector:null,deltaX:ax,deltaY:ay});
       rx-=ax;ry-=ay}
     return {appliedX:dx-rx,appliedY:dy-ry,remainingX:rx,remainingY:ry,scrolled}};
   // 目标显露:原生 scrollIntoView 穿祖先居中 -> 复检命中 -> 被内层容器裁剪
   // 则逐层居中 -> 被粘性头/浮层遮挡则按 planReveal 调偏移绕开,有界重试。
   // 旧逻辑:rect 与视口重叠就跳过滚动,滚完也不复检,遮挡直接报错给 agent。
   const revealElement=e=>{
     const attempts=[];const triedDirs=[];
     try{e.scrollIntoView({block:'center',inline:'center',behavior:'auto'})}catch{}
     attempts.push({step:'scrollIntoView-center'});
     for(let i=0;i<4;i++){
       const ph=placeholderSourceOf(e);
       const hit=hitTest(e,ph.overlay);
       if(hit.centerInViewport&&!hit.occluded&&!hit.clippedBy)
         return {attempts,occluded:false,occluder:null,clippedBy:null,centerInViewport:true};
       if(hit.clippedBy||!hit.centerInViewport){
         // 逐层把元素中心对到每个可滚祖先中心(内->外),再对窗口中心
         let moved=false;
         for(const a of scrollableAncestors(e)){
           const r=rectOf(e),ar=rectOf(a);
           const ddx=Math.round((r.x+r.width/2)-(ar.x+ar.width/2));
           const ddy=Math.round((r.y+r.height/2)-(ar.y+ar.height/2));
           if(Math.abs(ddx)<=4&&Math.abs(ddy)<=4)continue;
           const m=scrollMetricsOf(a);if(!m)continue;
           const ay=ddy>0?Math.min(ddy,Math.max(0,m.scrollHeight-m.clientHeight-m.scrollTop))
             :Math.max(ddy,-m.scrollTop);
           const ax=ddx>0?Math.min(ddx,Math.max(0,m.scrollWidth-m.clientWidth-m.scrollLeft))
             :Math.max(ddx,-m.scrollLeft);
           if(ax||ay){try{a.scrollTop=m.scrollTop+ay;a.scrollLeft=m.scrollLeft+ax}catch{}
             attempts.push({step:'center-in-ancestor',...descriptorOf(a),deltaX:ax,deltaY:ay});
             moved=true}}
         const r2=rectOf(e),cx2=r2.x+r2.width/2,cy2=r2.y+r2.height/2;
         if(cx2<0||cy2<0||cx2>=innerWidth||cy2>=innerHeight){
           const bx=scrollX||0,by=scrollY||0;
           try{window.scrollBy(Math.round(cx2-innerWidth/2),Math.round(cy2-innerHeight/2))}catch{}
           const ax=(scrollX||0)-bx,ay=(scrollY||0)-by;
           if(ax||ay){attempts.push({step:'center-in-window',deltaX:ax,deltaY:ay});moved=true}}
         if(moved)continue;
         if(!hit.occluded)break;
       }
       if(hit.occluded&&hit.occluder){
         const plan=planReveal({rect:hit.rect,viewport:{width:innerWidth,height:innerHeight},
           occluderRect:hit.occluder.rect,avoidDirections:triedDirs});
         if(plan.blocked){attempts.push({step:'occlusion-plan',blocked:true,reason:plan.reason});break}
         const applied=applyScrollDelta(e,plan.scrollDeltaX,plan.scrollDeltaY);
         attempts.push({step:'occlusion-shift',direction:plan.direction,
           planned:{deltaX:plan.scrollDeltaX,deltaY:plan.scrollDeltaY},
           appliedX:applied.appliedX,appliedY:applied.appliedY,scrolled:applied.scrolled});
         if(!applied.appliedX&&!applied.appliedY){
           if(plan.direction&&!triedDirs.includes(plan.direction)){triedDirs.push(plan.direction);continue}
           break}
         continue}
       break}
     const ph2=placeholderSourceOf(e);
     const final=hitTest(e,ph2.overlay);
     return {attempts,occluded:final.occluded,occluder:final.occluder,
       clippedBy:final.clippedBy,centerInViewport:final.centerInViewport}};
   // 内层可滚容器发现(state/scroll container:largest 共用):限量扫描,
   // 先用 scroll/client 尺寸差粗筛再读 overflow,避免全 DOM 强制布局。
   const collectScrollableElements=()=>{
     const out=[];let scanned=0;
     for(const root of allRoots()){
       if(scanned>=6000)break;
       let els=[];try{els=root.querySelectorAll('*')}catch{}
       for(const e of els){if(scanned++>=6000)break;
         try{if(!e.clientHeight||!e.clientWidth)continue;
           if((e.scrollHeight||0)<=e.clientHeight+4&&(e.scrollWidth||0)<=e.clientWidth+4)continue;
           if(!isScrollableEl(e))continue;
           const r=rectOf(e);if(r.width<=0||r.height<=0)continue;
           out.push({e,...descriptorOf(e),...scrollMetricsOf(e),
             rect:{x:Math.round(r.x),y:Math.round(r.y),width:Math.round(r.width),height:Math.round(r.height)},
             canScrollUp:(e.scrollTop||0)>0,
             canScrollDown:(e.scrollTop||0)<(e.scrollHeight||0)-e.clientHeight-1});
         }catch{}}}
     return rankScrollableContainers(out,8)};
   const scrollableContainersInfo=()=>collectScrollableElements()
     .map(({e,...rest})=>rest);
   // 白屏探针:轻量限量扫描,字段供 judgeBlankPage 判定(主进程同一口径)。
   const contentProbe=()=>{
     let textLength=0,scanned=0;
     try{const base=document.body||document.documentElement;
       const walker=document.createTreeWalker(base,NodeFilter.SHOW_TEXT);
       let node;while((node=walker.nextNode())&&scanned++<600&&textLength<2000){
         const pe=node.parentElement;
         if(pe&&/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(pe.tagName))continue;
         textLength+=String(node.nodeValue||'').replace(/\\s+/g,' ').trim().length}}catch{}
     let elementCount=0,interactiveCount=0,mediaCount=0;
     try{elementCount=document.getElementsByTagName
       ?document.getElementsByTagName('*').length
       :document.querySelectorAll('*').length}catch{}
     try{interactiveCount=Math.min(999,document.querySelectorAll(
       'button,a[href],input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="button"],[role="textbox"]').length)}catch{}
     try{mediaCount=document.querySelectorAll('img,video,canvas').length}catch{}
     const probe={url:location.href,title:document.title,
       readyState:document.readyState||'',textLength,elementCount,
       interactiveCount,mediaCount};
     return {...probe,...judgeBlankPage(probe),
       blankPage:judgeBlankPage(probe).blank}};
   // 占位关联:编辑器自身属性 > aria-labelledby > aria-label(占位式) >
   // 同容器占位覆盖层/兄弟(抖音激活后占位文字是独立覆盖层,未与编辑器关联,
   // 不关联则激活后按占位文字找不到编辑器)。结果按元素缓存,单次脚本内 DOM 不变。
   const phCache=new WeakMap();
   const placeholderSourceOf=e=>{
     if(phCache.has(e))return phCache.get(e);
     let out={placeholder:'',source:''};
     const attr=e.placeholder||(e.getAttribute&&(e.getAttribute('data-placeholder')||e.getAttribute('aria-placeholder')))||'';
     if(attr)out={placeholder:String(attr),source:e.placeholder?'placeholder-attr':'data-placeholder'};
     else if(isRealEditor(e)){
       const ids=((e.getAttribute&&e.getAttribute('aria-labelledby'))||'').split(/\\s+/).filter(Boolean);
       for(const id of ids){let lab=null;const root=e.getRootNode&&e.getRootNode();
         try{lab=root&&root.getElementById?root.getElementById(id):document.getElementById(id)}catch{}
         if(lab){const t=ownText(lab);if(t&&t.length<=80){out={placeholder:t,source:'aria-labelledby'};break}}}
       if(!out.placeholder){
         const aria=(e.getAttribute&&e.getAttribute('aria-label'))||'';
         if(isPlaceholderText(aria))out={placeholder:aria,source:'aria-label'}}
       if(!out.placeholder){
         const er=rectOf(e);let box=composedParent(e);
         for(let level=0;box&&level<3&&!out.placeholder;level++,box=composedParent(box)){
           const br=rectOf(box);if(br.height>420||br.width>2400)break;
           let els=[];try{els=box.querySelectorAll('div,span,p,[data-placeholder],[aria-placeholder]')}catch{}
           let scanned=0;
           for(const o of els){if(scanned++>240)break;
             if(o===e||isComposedAncestor(o,e)||isComposedAncestor(e,o))continue;
             if(isRealEditor(o)||/^(BUTTON|A|SELECT|TEXTAREA|INPUT)$/.test(o.tagName))continue;
             const oAttr=(o.getAttribute&&(o.getAttribute('data-placeholder')||o.getAttribute('aria-placeholder')))||'';
             if(!oAttr&&(o.childElementCount||0)>8)continue;
             const t=oAttr||ownText(o);
             if(!t||t.length>60)continue;
             if(!oAttr&&!isPlaceholderText(t)&&!/placeholder/.test(hintText(o)))continue;
             if(!visBasic(o))continue;
             const orr=rectOf(o),sameParent=composedParent(o)===composedParent(e);
             if(overlap(orr,er,10)||(sameParent&&Math.abs(orr.top-er.top)<=Math.max(24,er.height)
               &&orr.left<er.right+40&&orr.right>er.left-40)){
               out={placeholder:t,source:'overlay',overlay:o};break}}}}
     }
     phCache.set(e,out);return out};
   const placeholderOf=e=>placeholderSourceOf(e).placeholder;
   // 点击激活型占位区:本身不是编辑器,点击后才懒挂载 contenteditable/textarea。
   // 强信号才认定(占位属性/占位文字/语义类名+文字/role 组合),防把普通文本误触。
   const actCache=new WeakMap();
   const activatableOf=e=>{
     if(actCache.has(e))return actCache.get(e);
     let out=null;
     try{
       const role=roleOf(e);
       const inInteractive=composedAncestors(e,3).some(a=>/^(BUTTON|A)$/.test(a.tagName)
         ||/^(button|link)$/.test(roleOf(a)));
       const excluded=isRealEditor(e)||inInteractive
         ||/^(BUTTON|A|SELECT|TEXTAREA|INPUT|LABEL|OPTION|IMG|SVG)$/.test(e.tagName)
         ||/^(button|link|tab|menuitem|checkbox|radio|switch|option|listbox)$/.test(role)
         ||(e.getAttribute&&e.getAttribute('aria-hidden')==='true')
         ||!!(e.disabled||(e.getAttribute&&e.getAttribute('aria-disabled')==='true'));
       const attrPh=(e.getAttribute&&(e.getAttribute('data-placeholder')||e.getAttribute('aria-placeholder')))||'';
       if(!excluded&&(attrPh||(e.childElementCount||0)<=8)){
         const text=ownText(e);
         const aria=(e.getAttribute&&e.getAttribute('aria-label'))||'';
         const hint=hintText(e),semantic=SEMANTIC_HINT_RE.test(hint);
         const roleSignal=/^(combobox|searchbox|textbox)$/.test(role);
         const cursorText=styleOf(e).cursor==='text';
         const phText=isPlaceholderText(text)?text:(isPlaceholderText(aria)?aria:'');
         const placeholder=attrPh||phText
           ||((semantic||roleSignal)&&text&&text.length<=60?text:'')
           ||((semantic||roleSignal)&&aria&&aria.length<=60?aria:'');
         const basis=[];
         if(attrPh)basis.push('data-placeholder');
         if(phText)basis.push('placeholder-text');
         if(semantic)basis.push('semantic-class');
         if(roleSignal)basis.push('role:'+role);
         if(cursorText)basis.push('cursor:text');
         const strong=!!attrPh||!!phText||(semantic&&(!!text||!!aria))
           ||(roleSignal&&(semantic||cursorText));
         const r=rectOf(e);
         const sizeOk=r.width>=36&&r.width<=2400&&r.height<=220;
         const hasInteractiveDesc=(()=>{try{return !!(e.querySelector
           &&e.querySelector('button,a[href],[role="button"]'))}catch{return false}})();
         if(placeholder&&strong&&sizeOk&&!hasEditorDescendant(e)
           &&!(hasInteractiveDesc&&!attrPh&&!phText)){
           // 已挂载编辑器的占位覆盖层不是独立激活区:近旁有重叠的真实编辑器时归编辑器
           let overlayOfEditor=false,box=composedParent(e);
           for(let level=0;box&&level<2&&!overlayOfEditor;level++,box=composedParent(box)){
             if(!box.querySelectorAll)continue;
             let eds=[];try{eds=box.querySelectorAll(EDITOR_DESC_SEL)}catch{}
             let n=0;for(const ed of eds){if(n++>40)break;
               if(ed!==e&&overlap(rectOf(e),rectOf(ed),10)){overlayOfEditor=true;break}}}
           if(!overlayOfEditor)
             out={activatable:true,placeholder:String(placeholder).slice(0,120),basis};
         }
       }
     }catch{}
     actCache.set(e,out);return out};
   const promoteActivatable=(e,act)=>{
     let cur=e;
     for(let i=0;i<3;i++){const p=composedParent(cur);
       if(!p||/^(BODY|HTML|MAIN)$/.test(p.tagName))break;
       const r=rectOf(p);if(r.width<36||r.width>2400||r.height>220)break;
       const pt=ownText(p);
       if(pt!==ownText(e)&&pt!==act.placeholder)break;
       if(hasEditorDescendant(p))break;
       cur=p}
     return cur};
   // 激活区扫描限量防卡死:语义选择器原生匹配 + 占位文字文本节点扫描,
   // 各有硬上限;同占位文字的祖先/后代只留最外层点击区,避免重复候选歧义。
   const collectActivatable=(roots)=>{
     const out=[],seen=new Set();
     const push=e=>{
       if(out.length>=120||!e||seen.has(e))return;
       const act=activatableOf(e);if(!act)return;
       const zone=promoteActivatable(e,act);
       const zact=zone===e?act:(activatableOf(zone)||act);
       if(seen.has(zone))return;
       for(let i=out.length-1;i>=0;i--){const o=out[i];
         if(o.act.placeholder===zact.placeholder&&isComposedAncestor(o.e,zone))return;
         if(o.act.placeholder===zact.placeholder&&isComposedAncestor(zone,o.e)){
           seen.delete(o.e);out.splice(i,1)}}
       seen.add(zone);out.push({e:zone,act:zact})};
     const SEM_SEL='[data-placeholder],[aria-placeholder],[role="combobox"],[role="searchbox"],'
       +'[class*="placeholder" i],[id*="placeholder" i],[class*="comment-input" i],[class*="comment_input" i],'
       +'[class*="input-placeholder" i],[class*="reply-input" i],[class*="message-input" i],[class*="editor" i]';
     let scanned=0;
     for(const root of roots){if(scanned>4000||out.length>=120)break;
       let els=[];try{els=root.querySelectorAll(SEM_SEL)}catch{}
       for(const e of els){if(scanned++>4000)break;push(e)}}
     let textScanned=0;
     for(const root of roots){
       if(textScanned>=12000||out.length>=120)break;
       const base=root===document?(document.body||document.documentElement):root;
       let walker;try{walker=document.createTreeWalker(base,NodeFilter.SHOW_TEXT)}catch{continue}
       let node;
       while((node=walker.nextNode())&&textScanned++<12000&&out.length<120){
         const t=String(node.nodeValue||'').replace(/\\s+/g,' ').trim();
         if(!t||t.length>48||!isPlaceholderText(t))continue;
         if(node.parentElement)push(node.parentElement)}}
     return out.map(x=>x.e)};
   const collect=(prioritizeEditable)=>{
     const out=[];const seen=new Set();
     const add=e=>{if(out.length>=4000||seen.has(e))return;
       // tabindex=-1 只丢无语义元素:语义编辑元素(textbox/combobox/searchbox/
       // data-placeholder/激活区)即使 tabindex=-1 也保留,抖音激活后编辑器即此类。
       if(e.getAttribute&&e.getAttribute('tabindex')==='-1'
         &&!/^(INPUT|TEXTAREA|BUTTON|SELECT)$/.test(e.tagName)&&!isRealEditor(e)
         &&!/^(textbox|combobox|searchbox)$/.test(roleOf(e))
         &&!(e.getAttribute('data-placeholder')||e.getAttribute('aria-placeholder'))
         &&!activatableOf(e))return;
       seen.add(e);out.push(e)};
     const roots=allRoots();
     if(prioritizeEditable) // fill/type 先收编辑框,避免 4000 上限被前面的链接/按钮占满
       for(const root of roots){let els=[];try{els=root.querySelectorAll(EDIT_SEL)}catch{}
         for(const e of els)add(e)}
     for(const e of collectActivatable(roots))add(e);
     for(const root of roots){let els=[];try{els=root.querySelectorAll(SEL)}catch{}
       for(const e of els)add(e)}
     return out};
   // vis 放宽:零高但有可见占位覆盖层/可见容器的编辑器或激活区仍算可见
   // (懒挂载编辑器挂载初期/占位容器常零高,旧判定直接判不可见)。
   const vis=e=>{
     if(visBasic(e))return true;
     try{const r=e.getBoundingClientRect(),st=styleOf(e);
       if(st.visibility==='hidden'||st.display==='none'||+st.opacity===0)return false;
       if(r.width<=0||r.height>0)return false;
       const ph=placeholderSourceOf(e);
       if(!ph.placeholder&&!activatableOf(e))return false;
       if(ph.overlay&&visBasic(ph.overlay))return true;
       let box=composedParent(e);
       for(let i=0;box&&i<4;i++,box=composedParent(box))
         if(visBasic(box))return true;
       return false}catch{return false}};
   const effectiveRect=e=>{
     const r=rectOf(e);
     if(r.width>0&&r.height>0)return {rect:r,adjusted:false};
     const ph=placeholderSourceOf(e);
     if(ph.overlay){const orr=rectOf(ph.overlay);
       if(orr.width>0&&orr.height>0)return {rect:orr,adjusted:true}}
     let box=composedParent(e);
     for(let i=0;box&&i<4;i++,box=composedParent(box)){const br=rectOf(box);
       if(br.width>0&&br.height>0)
         return {rect:{x:r.width>0?r.x:br.x,y:br.y,width:r.width>0?r.width:br.width,
           height:Math.min(48,br.height),left:r.width>0?r.left:br.left,top:br.top,
           right:(r.width>0?r.left:br.left)+(r.width>0?r.width:br.width),
           bottom:br.top+Math.min(48,br.height)},adjusted:true}}
     return {rect:r,adjusted:false}};
   const selectorError=sel=>{if(!sel)return null;
     try{if(document.querySelector)document.querySelector(sel);
       else if(document.querySelectorAll)document.querySelectorAll(sel);
       return null}catch(err){return String(err&&err.message||err)}};
   const invalidSelectorResult=(sel,err,stage)=>({ok:false,code:'invalid_selector',
     layer:'automation',stage:stage||'locate',retryable:false,
     error:'invalid selector '+JSON.stringify(String(sel))+': '+err,
     selector:String(sel),candidates:[]});
   const rawValue=e=>{
     if(e.tagName==='INPUT'||e.tagName==='TEXTAREA')return e.value||'';
     return (e.innerText||e.textContent||'')};
   const cleanValue=e=>{
     const raw=rawValue(e);
     const act=activatableOf(e);
     const ph=placeholderOf(e)||(act?act.placeholder:'');
     // 只在真实值与占位完全相等时视为空,绝不按长度盲删首字(小红书占位前缀问题)
     if(ph&&raw.trim()===ph.trim())return {value:'',rawValue:raw,placeholder:ph,placeholderOnly:true};
     return {value:raw,rawValue:raw,placeholder:ph,placeholderOnly:false}};
   const hintOf=e=>{try{return [e.className&&e.className.baseVal!==undefined?e.className.baseVal:e.className,
     e.id,e.getAttribute&&e.getAttribute('data-testid')].filter(Boolean).join(' ').slice(0,120)}catch{return ''}};
   const fields=e=>{const act=activatableOf(e);
     return {text:ownText(e).slice(0,120),
     aria:(e.getAttribute&&e.getAttribute('aria-label'))||'',title:e.title||'',
     placeholder:placeholderOf(e)||(act?act.placeholder:''),value:cleanValue(e).value.slice(0,120),
     role:roleOf(e),tag:e.tagName,
     type:(e.getAttribute&&e.getAttribute('type'))||'',hint:hintOf(e),
     disabled:!!(e.disabled||(e.getAttribute&&(e.getAttribute('aria-disabled')==='true'
       ||e.getAttribute('disabled')!=null)))}};
   const iconOnlyOf=e=>{const t=ownText(e);
     return !t&&!!(e.querySelector&&e.querySelector('svg,img'))};
   const info=e=>{const eff=effectiveRect(e),r=eff.rect,cv=cleanValue(e),f=fields(e);
     const act=activatableOf(e),phSrc=placeholderSourceOf(e);
     // shadow 内元素 elementFromPoint 只返回宿主,旧判定 top.contains(e) 跨 shadow
     // 恒为 false -> 评论框被误判遮挡拒绝输入。hitTest 深挖到 shadow 内层 +
     // 组合祖先判定;占位覆盖层盖在编辑器上不算遮挡。遮挡时带 occluder 描述。
     const hit=hitTest(e,phSrc.overlay);
     const occluded=hit.occluded
     const vl=arg.valueLimit||500;
     return {tag:e.tagName,role:f.role,aria:f.aria,title:f.title,placeholder:f.placeholder,
       placeholderSource:phSrc.source||(act?'activatable':''),
       text:f.text.slice(0,80),editable:isRealEditor(e),
       activatable:!!act,...(act?{activation:'click',activatableBasis:act.basis}:{}),
       contentEditable:!!e.isContentEditable,value:cv.value.slice(0,vl),rawValue:cv.rawValue.slice(0,vl),
       placeholderOnly:cv.placeholderOnly,visible:vis(e),occluded,
       ...(occluded?{occluder:hit.occluder}:{}),
       centerInViewport:hit.centerInViewport,
       ...(hit.clippedBy?{clippedBy:hit.clippedBy}:{}),
       disabled:f.disabled,
       type:f.type,iconOnly:iconOnlyOf(e),rectAdjusted:eff.adjusted,
       rect:{x:Math.round(r.x*100)/100,y:Math.round(r.y*100)/100,width:Math.round(r.width*100)/100,height:Math.round(r.height*100)/100},
       inViewport:r.bottom>0&&r.right>0&&r.top<innerHeight&&r.left<innerWidth,
       inShadow:!!(e.getRootNode&&e.getRootNode()!==document)}};
   const viewport=()=>({width:innerWidth,height:innerHeight,devicePixelRatio:devicePixelRatio||1,
     scrollX:scrollX||0,scrollY:scrollY||0,
     pageWidth:document.documentElement?document.documentElement.scrollWidth:innerWidth,
     pageHeight:document.documentElement?document.documentElement.scrollHeight:innerHeight});
   const kind=${JSON.stringify(kind)};
   if(kind==='viewport')return {url:location.href,title:document.title,viewport:viewport()};
   if(kind==='frames'){const out=[];
     for(const e of document.querySelectorAll('iframe,frame')){if(out.length>=24)break;
       const r=e.getBoundingClientRect();
       out.push({src:e.src||'',name:e.name||'',title:e.title||'',
         rect:{x:Math.round(r.x*100)/100,y:Math.round(r.y*100)/100,
           width:Math.round(r.width*100)/100,height:Math.round(r.height*100)/100},
         visible:r.width>0&&r.height>0})}
     return {frames:out,viewport:viewport()};}
   if(kind==='contentProbe')return contentProbe();
   // scroll 目标解析:容器本身 / 锚点的最近可滚祖先 / 最大内层容器 /
   // 视口点下容器 / 整页。命中元素不可滚时解析到祖先并在结果说明,
   // 不再对不可滚元素 scrollBy 静默无动作(旧行为 moved:false 无解释)。
   const findScrollAnchor=()=>{
     const sel=arg.selector||arg.targetSelector;
     if(sel){const found=deepQueryAll(sel);
       return found.find(e=>vis(e))||found[0]||null}
     const txt=arg.text||arg.targetText;
     if(txt){const q=norm(txt);
       if(arg.targetText){ // 锚点按占位/文字找交互元素(标题框等)
         for(const e of collect(true)){if(!vis(e))continue;const f=fields(e);
           if([f.placeholder,f.text,f.aria,f.title].some(v=>v&&norm(v).includes(q)))return e}}
       let best=null,bestArea=Infinity,scanned=0;
       for(const e of document.querySelectorAll('div,section,main,ul,ol,aside,article')){
         if(scanned++>6000)break;
         const t=norm((e.textContent||'').slice(0,4000));
         if(!t.includes(q))continue;
         const r=e.getBoundingClientRect(),area=r.width*r.height;
         if(area>0&&area<bestArea){best=e;bestArea=area}}
       return best}
     return null};
   const resolveScrollTarget=()=>{
     if(arg.container==='page')return {el:null,resolvedFrom:'page',anchor:null};
     if(arg.container==='largest'){
       const top=collectScrollableElements()[0];
       return top?{el:top.e,resolvedFrom:'largest-inner-container',anchor:null}
         :{el:null,resolvedFrom:'page-fallback-no-inner-container',anchor:null}}
     if(arg.atX!=null&&arg.atY!=null){
       const top=deepFromPoint(arg.atX,arg.atY);
       if(top){if(isScrollableEl(top))
           return {el:top,resolvedFrom:'at-point',anchor:top};
         const anc=scrollableAncestors(top)[0];
         if(anc)return {el:anc,resolvedFrom:'at-point-ancestor',anchor:top}}
       return {el:null,resolvedFrom:'page-fallback-at-point',anchor:top||null}}
     const sel=arg.selector||arg.targetSelector,txt=arg.text||arg.targetText;
     if(sel||txt){
       const anchor=findScrollAnchor();
       if(!anchor)return {el:null,resolvedFrom:'not-found',anchor:null,notFound:true};
       const anchorOnly=!!(arg.targetSelector||arg.targetText);
       if(!anchorOnly&&isScrollableEl(anchor))
         return {el:anchor,resolvedFrom:'self',anchor};
       const anc=scrollableAncestors(anchor)[0];
       if(anc)return {el:anc,resolvedFrom:anchorOnly?'anchor-ancestor':'ancestor',anchor};
       return {el:null,resolvedFrom:'page-fallback-no-scrollable-ancestor',anchor}}
     return {el:null,resolvedFrom:'page',anchor:null}};
   const scrollTargetInfo=resolved=>{
     const el=resolved.el;
     if(!el)return null;
     const r=el.getBoundingClientRect();
     return {...descriptorOf(el),resolvedFrom:resolved.resolvedFrom,
       ...(resolved.anchor&&resolved.anchor!==el?{anchor:descriptorOf(resolved.anchor)}:{}),
       scrollLeft:el.scrollLeft,scrollTop:el.scrollTop,
       scrollWidth:el.scrollWidth,scrollHeight:el.scrollHeight,
       clientWidth:el.clientWidth,clientHeight:el.clientHeight,
       canScrollUp:(el.scrollTop||0)>0,
       canScrollDown:(el.scrollTop||0)<(el.scrollHeight||0)-(el.clientHeight||0)-1,
       rect:{x:Math.round(r.x),y:Math.round(r.y),width:Math.round(r.width),height:Math.round(r.height)}}};
   const scrollLocatorError=()=>{
     const sel=arg.selector||arg.targetSelector;
     if(!sel)return null;
     const serr=selectorError(sel);
     return serr?invalidSelectorResult(sel,serr,'scroll'):null};
   if(kind==='scrollInfo'){
     const lerr=scrollLocatorError();
     if(lerr)return {...lerr,viewport:viewport(),target:null,found:false};
     const resolved=resolveScrollTarget();
     return {viewport:viewport(),target:scrollTargetInfo(resolved),
       resolvedFrom:resolved.resolvedFrom,found:!resolved.notFound};
   }
   if(kind==='scrollTo'){
     const lerr=scrollLocatorError();
     if(lerr)return {...lerr,found:false};
     const resolved=resolveScrollTarget();
     if(resolved.notFound)return {ok:false,found:false,resolvedFrom:resolved.resolvedFrom};
     const target=resolved.el;
     const el=target||document.scrollingElement||document.documentElement;
     const behavior=arg.behavior||'auto';
     if(arg.mode==='edge'){
       const top=arg.to==='bottom'?(el.scrollHeight||0):0;
       if(target)target.scrollTo({left:target.scrollLeft,top,behavior});
       else window.scrollTo({left:scrollX||0,top,behavior});
     }else if(arg.mode==='absolute'){
       const x=arg.x==null?el.scrollLeft:arg.x,y=arg.y==null?el.scrollTop:arg.y;
       if(target)target.scrollTo({left:x,top:y,behavior});
       else window.scrollTo({left:x,top:y,behavior});
     }else if(target){target.scrollBy({left:arg.deltaX||0,top:arg.deltaY||0,behavior})}
     else window.scrollBy({left:arg.deltaX||0,top:arg.deltaY||0,behavior});
     return {ok:true,found:true,resolvedFrom:resolved.resolvedFrom,
       target:scrollTargetInfo(resolved)};
   }
   if(kind==='state'||kind==='stateText'){
     const errors=[];let items=[];
     if(kind==='state'){try{const visEls=[];
       for(const e of collect(true)){if(visEls.length>=80)break;if(vis(e))visEls.push(e)}
       items=visEls.map(e=>{try{return info(e)}catch(err){errors.push(String(err&&err.message||err));return null}}).filter(Boolean)}
       catch(err){errors.push(String(err&&err.message||err))}}
     let text='';
     try{ // 限量文本节点扫描,禁止整 body innerText 在重型页强制全量布局
       const cap=kind==='stateText'?6000:2000;const parts=[];let len=0,scanned=0;
       // 文本扫描穿透 open shadow(B站评论区文字在 shadow 内),总量仍限量防卡死
       for(const root of allRoots()){
         if(scanned>=8000||len>=cap)break;
         const base=root===document?(document.body||document.documentElement):root;
         let walker;try{walker=document.createTreeWalker(base,NodeFilter.SHOW_TEXT)}catch{continue}
         let node;
         while((node=walker.nextNode())&&scanned++<8000&&len<cap){
           const t=node.nodeValue.replace(/\\s+/g,' ').trim();if(!t)continue;
           const pe=node.parentElement;
           if(pe&&/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(pe.tagName))continue;
           parts.push(t);len+=t.length+1}}
       text=parts.join(' ').slice(0,cap)}
     catch(err){errors.push(String(err&&err.message||err))}
     let scrollableContainers=[],content=null;
     if(kind==='state'){
       try{scrollableContainers=scrollableContainersInfo()}catch(err){errors.push('scrollableContainers: '+String(err&&err.message||err))}
       try{content=contentProbe()}catch{}}
     return {url:location.href,title:document.title,text,
       buttons:items.filter(i=>i.text&&!i.activatable).map(i=>i.text.slice(0,60)).slice(0,40),
       inputs:items.filter(i=>i.editable||i.activatable).slice(0,20),elements:items,
       scrollableContainers,
       ...(content?{content,blankPage:!!content.blankPage}:{}),
       viewport:viewport(),errors};
   }
   // ---- 提交按钮推断 + 发送快照(抖音图标发送键 / 发送确认)----
   const deepActive=()=>{let a=document.activeElement;let guard=0;
     while(a&&a.shadowRoot&&a.shadowRoot.activeElement&&guard++<10)a=a.shadowRoot.activeElement;
     return a};
   let anchorError=null;
   const notActivatedError=(e,act,via)=>({ok:false,code:'input_not_activated',
     layer:'automation',stage:'locate',retryable:true,
     error:'submit anchor ('+via+') matched a click-to-activate placeholder zone ("'
       +act.placeholder+'") that is not an editor yet; type or click it first to mount '
       +'the editor, then retry submit. Not falling back to another input (e.g. search box).',
     placeholder:act.placeholder,activatable:true,rect:info(e).rect,candidates:[]});
   const findAnchor=()=>{
     anchorError=null;
     if(arg.nearSelector){
       const serr=selectorError(arg.nearSelector);
       if(serr){anchorError=invalidSelectorResult(arg.nearSelector,serr,'locate');return null}
       const f=deepQueryAll(arg.nearSelector).filter(vis);
       if(!f.length){anchorError={ok:false,code:'anchor_not_found',layer:'automation',
         stage:'locate',retryable:true,
         error:'nearSelector matched no visible element: '+arg.nearSelector
           +'; not falling back to another input (e.g. search box). Run state to see '
           +'inputs (activatable placeholder zones included), or type/click the '
           +'placeholder zone first to activate the editor.',
         nearSelector:arg.nearSelector,candidates:[]};return null}
       const act=activatableOf(f[0]);
       if(act){anchorError=notActivatedError(f[0],act,'nearSelector');return null}
       return f[0]}
     const nearQ=norm(arg.nearText||arg.near||'');
     const textInput=e=>e.tagName!=='INPUT'||/^(text|search|email|tel|url|password|)$/i.test(e.getAttribute('type')||'');
     const pool=collect(true).filter(e=>vis(e)
       &&((textInput(e)&&isRealEditor(e))||activatableOf(e)));
     const edits=pool.filter(e=>isRealEditor(e));
     if(nearQ){
       let bestEdit=null,bestEditScore=-1,bestZone=null,bestZoneScore=-1;
       for(const e of pool){const f=fields(e);let sc=-1;
         for(const v of [f.placeholder,f.aria,f.title,f.text]){const nv=norm(v);if(!nv)continue;
           const m=nv===nearQ?100:nv.includes(nearQ)?70:nearQ.includes(nv)?50:-1;
           if(m>sc)sc=m}
         if(isRealEditor(e)){if(sc>bestEditScore){bestEditScore=sc;bestEdit=e}}
         else if(sc>bestZoneScore){bestZoneScore=sc;bestZone=e}}
       if(bestEdit&&bestEditScore>=50&&bestEditScore>=bestZoneScore)return bestEdit;
       if(bestZone&&bestZoneScore>=50){
         anchorError=notActivatedError(bestZone,activatableOf(bestZone),'nearText');return null}
       anchorError={ok:false,code:'anchor_not_found',layer:'automation',stage:'locate',
         retryable:true,
         error:'nearText matched no visible input or activatable placeholder zone: "'
           +(arg.nearText||arg.near)+'"; not falling back to another input (e.g. search '
           +'box). Run state to see inputs (activatable placeholder zones included), '
           +'check the placeholder text, or activate/type first.',
         nearText:arg.nearText||arg.near,candidates:[]};
       return null}
     const actEl=deepActive();
     if(actEl&&actEl!==document.body&&isRealEditor(actEl))return actEl;
     // 已打好字待发送的输入框:有真实值且可见,优先靠视口下部的(评论框通常在底部)
     const filled=edits.filter(e=>cleanValue(e).value.trim());
     if(filled.length){filled.sort((a,b)=>b.getBoundingClientRect().bottom-a.getBoundingClientRect().bottom);
       return filled[0]}
     const inView=edits.find(e=>{const r=e.getBoundingClientRect();
       return r.bottom>0&&r.top<innerHeight})||edits[0]||null;
     if(inView)return inView;
     const zone=pool.find(e=>activatableOf(e));
     if(zone){anchorError=notActivatedError(zone,activatableOf(zone),'submit');return null}
     return null};
   const findSubmit=()=>{
     const anchor=findAnchor();
     if(anchorError)return {anchor:null,candidates:[],error:anchorError};
     if(!anchor)return {anchor:null,candidates:[]};
     const ar=anchor.getBoundingClientRect();
     const containers=[anchor,...composedAncestors(anchor,8)];
     const seen=new Set();let pool=[];
     for(let level=0;level<containers.length;level++){
       const box=containers[level];
       const roots=box===anchor?[]:allRoots(box);
       const btns=[];
       for(const root of roots){let els=[];try{
         els=root.querySelectorAll('button,[role="button"],input[type="submit"],input[type="button"],a[href]')}catch{}
         for(const e of els)if(e!==anchor&&!seen.has(e)){seen.add(e);btns.push(e)}}
       // 容器本身若是按钮型祖先也算候选
       if(box!==anchor&&/^(BUTTON|A)$/.test(box.tagName)&&!seen.has(box)){seen.add(box);btns.push(box)}
       for(const e of btns){
         if(!vis(e))continue;
         const r=e.getBoundingClientRect();if(r.width<8||r.height<8||r.width>320||r.height>120)continue;
         const f=fields(e);
         const desc={text:f.text,aria:f.aria,title:f.title,type:f.type,hint:f.hint,
           disabled:f.disabled,iconOnly:iconOnlyOf(e),
           inForm:!!composedAncestors(e,6).some(a=>a.tagName==='FORM'),
           nearInput:level<=5,
           rightOfInput:r.left>=ar.left+ar.width*0.5&&Math.abs((r.top+r.height/2)-(ar.top+ar.height/2))<Math.max(80,ar.height),
           belowInput:r.top>=ar.top+ar.height*0.5&&r.top<ar.bottom+160};
         const sc=scoreSubmitCandidate(desc);
         // 容器越远推断越弱:逐级衰减,避免抓到页面别处的发布按钮。
         // disabled 的强语义候选保留入池(semantic 不扣 disabled 分):
         // 发送键未启用时应报 element_disabled,不许表情/@键顶替被点。
         const score=sc.score-level*6;
         const semantic=score+(desc.disabled?40:0);
         if(score>=45||(desc.disabled&&semantic>=65))
           pool.push({e,score:semantic,field:'submit-inference',inferred:sc.inferred,basis:sc.basis,level});
       }
       // 近容器已有强候选就不再扩大范围
       if(pool.some(c=>c.score>=85))break;
     }
     // 图标按钮中位置最右下者更像发送键(表情/图片键通常在左侧),给小幅加分拉开差距;
     // 仍接近时由主进程报 ambiguous,不误触。
     const icons=pool.filter(c=>iconOnlyOf(c.e));
     if(icons.length>1){let bestI=null,bestPos=-Infinity;
       for(const c of icons){const r=c.e.getBoundingClientRect();const pos=r.right+r.bottom;
         if(pos>bestPos){bestPos=pos;bestI=c}}
       if(bestI){bestI.score+=12;bestI.inferred+='+rightmost-icon'}}
     pool.sort((a,b)=>b.score-a.score);
     return {anchor,candidates:pool.slice(0,50)}};
   if(kind==='sendSnapshot'){
     const sub=findSubmit();
     if(sub.error)return {ok:false,...sub.error,anchorFound:false,inputValue:'',
       buttonPresent:false,buttonDisabled:null,buttonInferred:null,toastTexts:[],
       textOccurrences:null};
     const {anchor,candidates}=sub;
     const top=candidates[0]||null;
     const toastTexts=[];
     for(const e of deepQueryAll('[role="status"],[role="alert"],[class*="toast"],[class*="Toast"]')){
       if(!vis(e))continue;const t=(e.textContent||'').replace(/\\s+/g,' ').trim();
       if(t&&t.length<120)toastTexts.push(t);if(toastTexts.length>=8)break}
     let textOccurrences=null;
     const needle=String(arg.needle||(anchor?cleanValue(anchor).value:'')||'').trim();
     if(needle){textOccurrences=0;let scanned=0;
       for(const root of allRoots()){
         if(scanned>=8000)break;
         const base=root===document?(document.body||document.documentElement):root;
         let walker;try{walker=document.createTreeWalker(base,NodeFilter.SHOW_TEXT)}catch{continue}
         let node;
         while((node=walker.nextNode())&&scanned++<8000){
           if(node.nodeValue&&node.nodeValue.includes(needle))textOccurrences++}}}
     return {ok:true,anchorFound:!!anchor,
       inputValue:anchor?cleanValue(anchor).value.slice(0,500):'',
       buttonPresent:!!top,buttonDisabled:top?!!fields(top.e).disabled:null,
       buttonInferred:top?top.inferred:null,toastTexts,textOccurrences};
   }
   // locate / read:返回候选列表+分数,歧义判定在主进程统一契约层
   let candidates=[];
   if(arg.intent==='submit'||arg.submit){
     const sub=findSubmit();
     if(sub.error)return sub.error;
     candidates=sub.candidates;
   }else if(arg.selector){
     const serr=selectorError(arg.selector);
     if(serr)return invalidSelectorResult(arg.selector,serr,'locate');
     const found=deepQueryAll(arg.selector);
     candidates=found.filter(vis).slice(0,50).map(e=>({e,score:100,field:'selector'}));
     if(!candidates.length&&found.length)candidates=found.slice(0,50).map(e=>({e,score:90,field:'selector-hidden'}));
   }else{
     const q=norm(arg.text||arg.label||arg.aria||'');
     if(q){
       for(const e of collect(!!arg.prioritizeEditable)){
         if(!vis(e))continue;
         const f=fields(e);let best=-1,bf=null;
         for(const k of ['text','aria','title','placeholder','value']){
           const v=norm(f[k]);if(!v)continue;let s=-1;
           if(v===q)s=100;else if(!arg.exact&&v.startsWith(q))s=80;else if(!arg.exact&&v.includes(q))s=60;
           if(s>best){best=s;bf=k}}
         if(best<0)continue;
         if(arg.role&&f.role===arg.role)best+=15;
         if(e.tagName==='BUTTON'||f.role==='button')best+=5;
         // 已挂载编辑器优先于同占位文字的激活区;激活区优先于同文字普通文本
         if(isRealEditor(e))best+=15;else if(activatableOf(e))best+=10;
         candidates.push({e,score:best,field:bf});
       }
       candidates.sort((a,b)=>b.score-a.score);
     }
   }
   const candInfo=candidates.slice(0,50).map((c,i)=>{const inf=info(c.e);
     return {index:i,score:c.score,matchedField:c.field,
       ...(c.inferred?{inferred:c.inferred,basis:c.basis}:{}),...inf,
       value:String(inf.value||'').slice(0,80),rawValue:String(inf.rawValue||'').slice(0,80)}});
   if(!candidates.length)return {ok:false,code:'not_found',layer:'automation',
     stage:'locate',retryable:false,
     error:(arg.intent==='submit'||arg.submit)
       ?'submit button not found near the input (icon button inference found no candidate; if the comment box is a click-to-activate placeholder zone, type/click it first to mount the editor, then retry; state inputs lists activatable zones)'
       :arg.exact?'no exact match':'element not found (open shadow DOM 已穿透;closed shadow DOM 够不到时用 coordinateClick 坐标点击兜底)',
     candidates:[]};
   const idx=(arg.index!=null?Number(arg.index):(arg.nth!=null?Number(arg.nth):0));
   const chosen=candidates[Math.max(0,Math.min(candidates.length-1,Number.isFinite(idx)?idx:0))];
   const el=chosen.e;
   let reveal=null;
   if(arg.scrollIntoView!==false&&kind!=='read')reveal=revealElement(el);
   return {ok:true,score:chosen.score,matchedField:chosen.field,
     ...(chosen.inferred?{inferred:chosen.inferred,basis:chosen.basis}:{}),
     candidates:candInfo,...info(el),...(reveal?{reveal}:{})};
  })()`
}

// ---- AI 鼠标指针可视化层:只显示,不参与输入;跟随真实输入坐标 ----
// 蓝色箭头(Leo 附图等效 SVG 还原,资产 desktop/assets/ai-cursor.png/.svg):
// 显示 30x30 CSS px,热点=白描边外尖端 (4.4,3.4),涟漪圆心与热点一致。
const CURSOR_JS=`(()=>{if(document.getElementById('__ai_cursor'))return;
 const d=document.createElement('div');d.id='__ai_cursor';
 d.style.cssText='position:fixed;left:0;top:0;width:30px;height:30px;z-index:2147483647;pointer-events:none;'+
  'opacity:0;transition:opacity .35s ease;will-change:transform;transform-origin:4.4px 3.4px';
 d.innerHTML='<svg width="30" height="30" viewBox="0 0 256 256">'+
  '<defs><filter id="__ai_glow" x="-40%" y="-40%" width="180%" height="180%">'+
  '<feDropShadow dx="0" dy="5" stdDeviation="11" flood-color="#2963ff" flood-opacity="0.55"/></filter></defs>'+
  '<g filter="url(#__ai_glow)" stroke-linejoin="round">'+
  '<path d="M49.6 36.1 L208.7 107.9 L162.3 134.3 L205.5 187.8 L175.5 205.2 L132.0 160.7 L103.1 204.5 Z" '+
  'fill="#ffffff" stroke="#ffffff" stroke-width="27.6"/>'+
  '<path d="M49.6 36.1 L208.7 107.9 L162.3 134.3 L205.5 187.8 L175.5 205.2 L132.0 160.7 L103.1 204.5 Z" '+
  'fill="#4670e2"/></g></svg>'+
  '<div id="__ai_ripple" style="position:absolute;left:-2.6px;top:-3.6px;width:14px;height:14px;'+
  'border:2.5px solid rgba(5,104,221,.85);border-radius:50%;opacity:0"></div>';
 (document.body||document.documentElement).appendChild(d);
 window.__aiCursor=(x,y,click)=>{
   d.style.opacity='1';d.style.transform='translate('+(x-4.4)+'px,'+(y-3.4)+'px)';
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
async function typeText(wc,text,human,ctx){
  // 真实键盘逐字输入:char 事件逐字进页面,中文同样逐字插入
  let sincePause=0
  for(const ch of String(text)){
    if(ctx){ctx.check('type');ctx.typedCount=(ctx.typedCount||0)+1}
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
  // 真实粘贴:写剪贴板后 Ctrl+V,事后恢复用户原剪贴板文本;
  // 剪贴板里有图片/文件等非文本内容时拒绝,避免 clear() 销毁用户剪贴板。
  let clipboard
  try{clipboard=require('electron').clipboard}catch{}
  if(!clipboard)throw Error('clipboard unavailable')
  const formats=clipboard.availableFormats?clipboard.availableFormats():[]
  if(formats.some(f=>!/^text\//.test(f)))
    throw Object.assign(Error('clipboard holds non-text content; paste mode refused to avoid destroying it, use default typing'),
      {code:'clipboard_busy',retryable:false})
  const prev=clipboard.readText()
  clipboard.writeText(String(text))
  try{await pressKey(wc,'V',['control']);await sleep(250)}
  finally{if(prev)clipboard.writeText(prev);else clipboard.clear()}
}
async function humanScroll(wc,parsed,human,ctx,point){
  // 分帧小步滚轮:单步上限 240px、步间留帧,避免对虚拟列表(抖音等)一次性大增量
  // 触发整页重排卡死;落点为视口/目标容器中心,不再用上次鼠标位置乱滚。
  const totalX=parsed.deltaX||0,totalY=parsed.deltaY||0
  const dist=Math.max(Math.abs(totalX),Math.abs(totalY))
  const steps=Math.max(1,Math.min(240,Math.ceil(dist/240))) // 单步≤240px 真上限
  const px=point?point.x:600,py=point?point.y:400
  await mouseEvent(wc,'mouseMoved',px,py);lastMouse={x:px,y:py}
  let sentX=0,sentY=0
  for(let i=0;i<steps;i++){
    if(ctx)ctx.check('scroll')
    // 累计取整分配余数,总增量不漂移
    const nx=Math.round(totalX*(i+1)/steps),ny=Math.round(totalY*(i+1)/steps)
    await mouseEvent(wc,'mouseWheel',px,py,{deltaX:nx-sentX,deltaY:ny-sentY})
    sentX=nx;sentY=ny
    if(i<steps-1)await sleep(steps>60?8:(parsed.behavior==='smooth'?(human?rand(40,90):32):(human?rand(24,70):16)))
  }
  return {steps}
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
const SEND_RE=/^(发送|发布|发表|立即发布|确认发布|确认发送|发送评论|发布评论|发表评论|发送回复|发布回复|post|send|publish|submit|tweet)(\s*[>»→])?$/i
// 命令执行器:本机回环接口与内置中继通道共用同一套规则
function createExecutor({home,getMember,getWhitelist,openEntry,resolveTab,listTabs,log,prepareAutomation,finishAutomation,isPaused,peekPaused,setMode,startSession,endSession}){
  let lastActionAt=0
  const queues=new Map() // memberCode -> promise chain(写操作串行,读操作不排队)
  function enqueue(key,fn){
    const prev=queues.get(key)||Promise.resolve()
    const run=prev.then(fn,fn)
    queues.set(key,run.catch(()=>{}))
    return run
  }
  async function executeInner(d,scope,ctx){
      const action=d.action
      const human=d.human!==false // 拟人化/真实输入默认开启
      if(action==='publish')return {ok:false,blocked:true,code:'publish_blocked',layer:'automation',stage:'validate',retryable:false,reason:'默认停在发布前,等 yo 确认,不自动发布'}
      const m=getMember(d.member)
      if(!m)throw Object.assign(Error('member not found: '+String(d.member||'(missing)')+'; pass a valid member code'),{code:'member_not_found',retryable:false})
      if(scope?.type==='member'&&m.code!==scope.member)
        return {ok:false,code:403,layer:'automation',stage:'validate',retryable:false,error:'forbidden: this token can only operate member '+scope.member}
      if(action==='tabs'){const tabs=listTabs(m)
        return {ok:true,tabs,activeTabId:(tabs.find(t=>t.active)||{}).tabId||null}}
      // 接管暂停:在建标签/导航之前拦截写操作,不先开标签再报 blocked
      const READONLY_EARLY=['state','screenshot','tabs','stopBeforePublish','activateTab','sessionEnd','done','stop']
      if(peekPaused&&peekPaused(m)&&!READONLY_EARLY.includes(action))
        return {ok:false,paused:true,blocked:true,code:'paused',layer:'automation',stage:'validate',retryable:true,
          reason:'yo 已接管,AI 操作暂停中;指令未执行,等交还后再继续'}
      // upload 白名单在开窗口之前校验
      let uploadFilesChecked=null
      if(action==='upload'){
        // 全局白名单对所有成员生效;未注入 getWhitelist 时回退成员旧字段(兼容旧调用方)。
        const dirs=typeof getWhitelist==='function'?getWhitelist():m.fileWhitelist
        uploadFilesChecked=(d.files||[]).map(f=>{
          const real=insideWhitelist(String(f),dirs)
          if(!real)throw Object.assign(Error('file outside whitelist: '+path.basename(String(f))),{code:'file_outside_whitelist',retryable:false})
          return real})
        if(!uploadFilesChecked.length)throw invalid(action,'upload needs files[]',{examples:[{action:'upload',files:['C:/whitelisted/a.png']}]})
      }
      // 操作间隔随机化,避免机械规律连点
      if(human&&lastActionAt&&!['state','screenshot','tabs'].includes(action)){
        const gap=Date.now()-lastActionAt
        if(gap<450)await sleep(Math.min(rand(350,1100)-Math.min(gap,350),Math.max(0,ctx.deadline-Date.now())))
      }
      ctx.stage='open-tab'
      let target=null,opened=null,navInfo=null
      if(action==='open'||action==='newTab'){
        const maxTabs=Number.isFinite(+d.maxTabs)?Math.max(1,Math.min(100,+d.maxTabs)):30
        const existing=listTabs(m)
        const reuse=!!d.reuse&&!d.newWindow // newWindow 无标签可复用,不能借 reuse 绕上限
        if(existing.length>=maxTabs&&!reuse)
          return {ok:false,code:'tab_limit',layer:'automation',stage:'open-tab',
            error:`tab limit reached (${existing.length}/${maxTabs}); close tabs or pass reuse:true / maxTabs`,
            tabs:existing,retryable:true}
        if(reuse&&existing.length>=maxTabs&&!existing.some(t=>!t.active))
          return {ok:false,code:'tab_limit',layer:'automation',stage:'open-tab',
            error:'reuse requested but all tabs are active; close a tab or raise maxTabs',
            tabs:existing,retryable:true}
        target=openEntry(m,d.url,{newWindow:!!d.newWindow,mode:d.mode||d.windowMode,
          activate:d.activate!==false,present:d.present||(d.foreground?'foreground':undefined),
          reuse})
        if(!target)throw Object.assign(Error('open failed'),{code:'open_failed',retryable:true})
        opened=target
        await waitLoad(target.tab.view.webContents,20000,ctx)
        navInfo=await navContent(target.tab.view.webContents,ctx,d,d.url)
        if(human&&!navInfo?.blank)await sleep(Math.min(rand(900,2200),Math.max(0,ctx.deadline-Date.now())))
      }else{
        target=resolveTab(m,d)
        if(!target){
          if(d.tabId)throw Object.assign(Error('tab not found: '+d.tabId+'; list tabs first'),{code:'tab_not_found',retryable:false})
          const maxTabs=Number.isFinite(+d.maxTabs)?Math.max(1,Math.min(100,+d.maxTabs)):30
          if(listTabs(m).length>=maxTabs)
            return {ok:false,code:'tab_limit',layer:'automation',stage:'open-tab',
              error:`tab limit reached (${maxTabs}); implicit tab creation refused, close tabs or pass maxTabs`,retryable:true}
          target=openEntry(m,action==='goto'?d.url:undefined,{mode:d.mode||d.windowMode,
            activate:d.activate!==false,present:d.present||(d.foreground?'foreground':undefined)})
          if(!target)throw Object.assign(Error('open failed'),{code:'open_failed',retryable:true})
          opened=target
          await waitLoad(target.tab.view.webContents,20000,ctx)
          if(human)await sleep(Math.min(rand(900,2200),Math.max(0,ctx.deadline-Date.now())))
        }
      }
      const {entry,tab}=target
      const wc=tab.view.webContents
      // 焦点规则:自动化不抢焦点、不拉回前台、最小化保持最小化继续操作;
      // 只切 AI 窗口内部的活动标签(focus=false),不激活宿主窗口。
      if(action!=='closeTab'&&entry.activateTab&&(d.activate!==false||action==='activateTab'))
        entry.activateTab(tab.id,false)
      const meta0=()=>({tabId:tab.id,member:m.code,mode:entry.mode||'front',
        createdTab:!!opened,isNewWindow:!!opened?.isNew,reusedTab:!!opened?.reused,
        active:entry.activeTabId===tab.id,
        paused:!!(isPaused&&isPaused(entry)),
        muted:entry.isMuted?!!entry.isMuted(tab):(tab.muteState?!!tab.muteState.muted:undefined),
        windowMinimized:entry.hostState?!!entry.hostState().minimized
          :!!(entry.win&&!entry.win.isDestroyed()&&entry.win.isMinimized()),
        windowVisible:entry.hostState?!!entry.hostState().visible
          :!!(entry.win&&!entry.win.isDestroyed()&&entry.win.isVisible()),
        url:wc.isDestroyed()?'':wc.getURL(),title:wc.isDestroyed()?'':wc.getTitle()})
      if(action==='sessionStart'||action==='begin'){if(startSession)startSession(entry);return {ok:true,action,session:true,...meta0()}}
      if(action==='sessionEnd'||action==='done'||action==='stop'){if(endSession)endSession(entry);return {ok:true,action,session:false,...meta0()}}
      if(action==='setMode'||action==='windowMode'){
        const mode=d.mode||d.windowMode||d.value
        const r=setMode?setMode(entry,mode):false
        const deferred=!!(r&&typeof r==='object'&&r.deferred)
        return {ok:deferred?true:!!r,action,deferred,
          ...(deferred?{reason:'用户已最小化窗口,模式切换延后到恢复时应用,不拉起窗口'}:{}),...meta0()}
      }
      const READONLY=['state','screenshot','tabs','stopBeforePublish','activateTab']
      if(isPaused&&isPaused(entry)&&!READONLY.includes(action)){
        log({member:m.code,action,tabId:tab.id,ok:false,paused:true})
        return {ok:false,paused:true,blocked:true,code:'paused',layer:'automation',stage:'validate',retryable:true,
          reason:'yo 已接管,AI 操作暂停中;指令未执行,等交还后再继续',...meta0()}
      }
      try{
      if(prepareAutomation)prepareAutomation(entry,tab,d)
      const meta=meta0
      // ---- 子 frame(iframe)支持:Cloudflare 验证等跨域 iframe 内容主文档
      // 定位不到。主进程 WebFrameMain 可在任意 frame 执行定位脚本;命中 rect
      // 加 iframe 在主视口的偏移后,真实鼠标(CDP)坐标即主视口 CSS 像素。
      const listFrames=async()=>{
        let frames=[]
        try{frames=(wc.mainFrame&&wc.mainFrame.framesInSubtree)||[]}catch{}
        let rects=[]
        try{rects=(await js(wc,pageScript('frames',{}),ctx,'frames',4000)).frames||[]}catch{}
        const used=new Set()
        return frames.map((f,i)=>{
          const url=(()=>{try{return f.url||''}catch{return ''}})()
          const name=(()=>{try{return f.name||''}catch{return ''}})()
          let rect=null
          if(i>0){
            let j=rects.findIndex((r,k)=>!used.has(k)&&r.src&&url
              &&(url.startsWith(r.src)||r.src.startsWith(url.split('#')[0])))
            if(j<0)j=rects.findIndex((r,k)=>!used.has(k)&&(name?r.name===name:true))
            if(j>=0){used.add(j);rect=rects[j].rect}}
          let crossOrigin=false
          try{crossOrigin=i>0&&!!url&&new URL(url).origin!==new URL(wc.getURL()).origin}catch{}
          return {index:i,url,name,isMain:i===0,rect,crossOrigin,_frame:f}
        })
      }
      const publicFrames=fs=>fs.map(({_frame,...rest})=>rest)
      const resolveFrame=async arg=>{
        if(arg.frameUrl==null&&arg.frameIndex==null&&arg.frame==null)return null
        const frames=await listFrames()
        const pick=core.pickFrame(publicFrames(frames),arg)
        if(pick.error)return {error:{ok:false,code:pick.code,layer:'automation',stage:'frame',
          retryable:true,error:pick.error,frames:publicFrames(frames),
          hint:'state 返回 frames 列表;用 frameIndex 精确选,或 coordinateClick 直接点 iframe rect 区域'}}
        const hit=frames[pick.hit.index]
        return {frame:hit._frame,info:publicFrames([hit])[0],offset:hit.rect||{x:0,y:0}}
      }
      const offsetRect=(rect,off)=>rect?{...rect,
        x:Math.round((rect.x+(off?.x||0))*100)/100,
        y:Math.round((rect.y+(off?.y||0))*100)/100}:rect
      const locate=async (arg,opts={})=>{
        ctx.stage='locate'
        const preview=!!(arg.preview||arg.dryRun)
        const fr=await resolveFrame(arg)
        if(fr&&fr.error)return fr.error
        const target=fr?fr.frame:wc
        const runLocate=async a=>{
          const r=await js(target,pageScript('locate',a),ctx,'locate',12000)
          if(fr&&r&&typeof r==='object'){
            if(r.rect)r.rect=offsetRect(r.rect,fr.offset)
            for(const c of r.candidates||[])if(c.rect)c.rect=offsetRect(c.rect,fr.offset)
            r.frame=fr.info;r.inFrame=true}
          return r}
        // 先只算候选不滚动:歧义/index 错误时页面不被滚走;判定通过后再滚到命中处取新 rect
        const r=await runLocate({...arg,scrollIntoView:false})
        if(!r.ok)return {...r,layer:r.layer||'automation',stage:r.stage||'locate',
          retryable:r.retryable!==undefined?r.retryable:false}
        let hitIndex=arg.index!=null?Number(arg.index):(arg.nth!=null?Number(arg.nth):0)
        let ambiguous=false
        if(!arg.selector){
          const pick=pickCandidate(r.candidates,{exact:!!arg.exact,index:arg.index,nth:arg.nth,
            allowAmbiguous:!!arg.allowAmbiguous,first:!!arg.first})
          if(pick.error){
            if(preview&&pick.code==='ambiguous_match')
              return {...r,ambiguous:true,hitIndex:0,candidates:pick.candidates}
            return {ok:false,code:pick.code,error:pick.error,candidates:pick.candidates,
              layer:'automation',stage:'locate',retryable:false,
              hint:'pass exact:true, index, or a more specific selector/text'}
          }
          hitIndex=pick.hit.index
        }else if(r.candidates&&r.candidates.length>1&&arg.index==null&&arg.nth==null&&!arg.allowAmbiguous&&!arg.first){
          if(preview)return {...r,ambiguous:true,hitIndex:0}
          return {ok:false,code:'ambiguous_match',layer:'automation',stage:'locate',retryable:false,
            error:'selector matched '+r.candidates.length+' elements; pass index or a more specific selector',
            candidates:r.candidates.slice(0,8),candidateCount:r.candidates.length}
        }
        if(preview||opts.noRelocate)return {...r,ambiguous,hitIndex}
        const hitCand=r.candidates[hitIndex]||r
        // 旧逻辑 rect 与视口重叠就跳过滚动:标题在内层容器里被裁剪/被粘性头
        // 盖住时 rect 仍在视口内,于是从不滚动、直接报 occluded。只有中心在
        // 视口内且未遮挡未裁剪才免滚;否则走 reveal 穿越可滚祖先+偏移绕开。
        if(hitCand.inViewport&&hitCand.visible!==false&&!hitCand.occluded
          &&hitCand.centerInViewport!==false&&!hitCand.clippedBy){
          // 已在视口内:按 index 重取一次准确 rect(不滚动)
          if(hitIndex===0)return {...r,hitIndex}
          const r2=await runLocate({...arg,index:hitIndex,scrollIntoView:false})
          return r2.ok?{...r2,candidates:r.candidates,hitIndex}:r
        }
        const r2=await runLocate({...arg,index:hitIndex,scrollIntoView:true})
        if(!r2.ok)return r2
        await sleep(Math.min(180,Math.max(0,ctx.deadline-Date.now()))) // scrollIntoView 后等布局稳定
        const r3=await runLocate({...arg,index:hitIndex,scrollIntoView:false})
        return r3.ok?{...r3,candidates:r.candidates,hitIndex}:{...r2,candidates:r.candidates,hitIndex}
      }
      // 点击激活区后等懒挂载编辑器出现:先按原定位文字/selector 轮询(占位覆盖层
      // 已关联到编辑器 placeholder),占位文字挂载后变化时再按激活区位置找近旁
      // 新编辑器;多个候选接近时报歧义不误选。preview 路径绝不调用本函数。
      const waitForEditor=async(d,fromLoc,timeoutMs)=>{
        ctx.stage='activate'
        const deadline=Math.min(ctx.deadline-200,Date.now()+(timeoutMs||3500))
        let last=null,iter=0
        while(Date.now()<deadline){
          await sleep(Math.min(220,Math.max(0,deadline-Date.now())))
          iter++
          let poll=null
          // 挂载后候选顺序变化,原 index/nth 不再适用;歧义由下方 eds 判定兜住
          const {index:_i,nth:_n,...pollArg}=d
          try{poll=await locate({...pollArg,prioritizeEditable:true,preview:true})}catch{break}
          last=poll
          if(poll&&poll.ok){
            const cands=(poll.candidates&&poll.candidates.length?poll.candidates:[poll])
            const eds=cands.filter(c=>c.editable&&c.visible!==false)
            if(eds.length===1)return {editor:eds[0],poll}
            if(eds.length>1){
              const pick=pickCandidate(eds,{exact:!!d.exact,
                allowAmbiguous:!!d.allowAmbiguous,first:!!d.first})
              if(pick.hit)return {editor:pick.hit,poll}
              return {ambiguous:true,candidates:eds.slice(0,8),poll}}
          }
          if(iter%3!==0)continue
          try{const st=await js(wc,pageScript('state',{}),ctx,'activate-state',6000)
            const near=(st.inputs||[]).filter(i=>i.editable&&i.visible!==false&&i.rect&&fromLoc.rect
              &&Math.abs((i.rect.x+i.rect.width/2)-(fromLoc.rect.x+fromLoc.rect.width/2))
                <=Math.max(240,fromLoc.rect.width)
              &&Math.abs((i.rect.y+i.rect.height/2)-(fromLoc.rect.y+fromLoc.rect.height/2))<=160)
            if(near.length===1)return {editor:near[0],poll}
          }catch{}
        }
        return {editor:null,poll:last}
      }
      const getViewport=async()=>{
        try{const r=await js(wc,pageScript('viewport',{}),ctx,'viewport',4000)
          return {...r.viewport,zoomFactor:wc.getZoomFactor()}}
        catch{const host=(entry.floatWin&&!entry.floatWin.isDestroyed())?entry.floatWin:entry.win
          const b=host&&!host.isDestroyed()&&host.getContentBounds?host.getContentBounds():{width:1200,height:800}
          let zoom=1;try{zoom=wc.isDestroyed()?1:wc.getZoomFactor()}catch{}
          // 兜底视口 = 宿主内容区 / zoom(悬浮缩放时 bounds 是物理小窗,不除 zoom 全错);
          // dpr 已含 zoom,兜底按 zoom 近似(显示器缩放未知时至少量级正确)
          return {width:Math.round(b.width/(zoom||1)),height:Math.round(b.height/(zoom||1)),
            devicePixelRatio:zoom||1,scrollX:0,scrollY:0,zoomFactor:zoom}}
      }
      const getState=async(arg={})=>{
        ctx.stage='state'
        const vp=await getViewport()
        const frames=publicFrames(await listFrames().catch(()=>[]))
        const fr=await resolveFrame(arg)
        if(fr&&fr.error)return {...fr.error,frames,tabId:tab.id,member:m.code}
        const target=fr?fr.frame:wc
        let structured=null,errors=[]
        try{structured=await js(target,pageScript('state',{}),ctx,'state-structured',9000)}
        catch(e){errors.push('structured: '+String(e.message||e))}
        if(fr&&structured){
          for(const list of [structured.elements,structured.inputs])
            for(const it of list||[])if(it.rect)it.rect=offsetRect(it.rect,fr.offset)
          structured.frame=fr.info;structured.inFrame=true}
        if(structured&&!structured.errors?.length)
          return {ok:true,...structured,frames,...viewportMeta({...vp,zoomFactor:vp.zoomFactor}),
            degraded:false,muted:meta0().muted,tabId:tab.id,member:m.code,active:entry.activeTabId===tab.id}
        if(structured?.errors?.length)errors.push(...structured.errors)
        // 单项失败不丢整层:结构化元素可用时保留,只标 degraded
        if(structured&&(structured.elements?.length||structured.text))
          return {ok:true,...structured,frames,...viewportMeta({...vp,zoomFactor:vp.zoomFactor}),
            degraded:true,errors,muted:meta0().muted,tabId:tab.id,member:m.code,active:entry.activeTabId===tab.id}
        // 分层降级:结构化失败/部分失败 -> 纯文本兜底 -> 宿主侧元信息兜底,单项失败不拖垮整个 state
        let textState=null
        try{textState=await js(wc,pageScript('stateText',{}),ctx,'state-text',5000)}
        catch(e){errors.push('text: '+String(e.message||e))}
        const base=textState||structured||{}
        return {ok:true,degraded:true,errors,
          url:base.url||meta().url,title:base.title||meta().title,
          text:base.text||'',buttons:base.buttons||[],inputs:base.inputs||[],
          elements:base.elements||[],
          scrollableContainers:base.scrollableContainers||[],frames,
          ...(base.content?{content:base.content,blankPage:!!base.blankPage}:{}),
          ...viewportMeta({...(base.viewport||vp),zoomFactor:vp.zoomFactor}),
          muted:meta0().muted,tabId:tab.id,member:m.code,active:entry.activeTabId===tab.id}
      }
      let result
      if(action==='open'||action==='newTab')
        result=navInfo?.blank?blankPageResult(action,navInfo,meta())
          :{ok:true,isNewWindow:!!opened?.isNew,reusedTab:!!opened?.reused,
            ...(navInfo?{content:navInfo}:{}),...meta()}
      else if(action==='goto'){ctx.stage='goto'
        if(entry.navigateTab(tab,d.url,false)===false)
          result={ok:false,code:'invalid_url',layer:'automation',stage:'goto',retryable:false,
            error:'goto url must be http(s): '+String(d.url),...meta()}
        else{await waitLoad(wc,20000,ctx);
          navInfo=await navContent(wc,ctx,d,d.url)
          if(human&&!navInfo?.blank)await sleep(Math.min(rand(900,2200),Math.max(0,ctx.deadline-Date.now())))
          result=navInfo?.blank?blankPageResult('goto',navInfo,meta())
            :{ok:true,loading:wc.isDestroyed()?false:wc.isLoading(),
              ...(navInfo?{content:navInfo}:{}),...meta()}}}
      else if(action==='activateTab')result={ok:true,...meta()}
      else if(action==='closeTab'){const closed=entry.closeTab(tab.id)
        result={ok:closed,closedTabId:tab.id,activeTabId:entry.activeTabId||null,tabs:listTabs(m)}}
      else if(action==='click'){
        const preview=!!(d.preview||d.dryRun)
        const isSubmit=d.intent==='submit'||!!d.submit
        const loc=await locate(d)
        if(!loc.ok)result={...loc,...meta()}
        else{
          const label=(loc.text||loc.aria||loc.title||'').trim()
          if(preview){
            result={ok:true,preview:true,ambiguous:!!loc.ambiguous,hit:{tag:loc.tag,text:label.slice(0,80),aria:loc.aria,
              role:loc.role,rect:loc.rect,score:loc.score,matchedField:loc.matchedField,
              placeholder:loc.placeholder||'',activatable:!!loc.activatable,
              ...(loc.activatable?{activation:'click',willActivate:true,
                activatableBasis:loc.activatableBasis}:{}),
              inferred:loc.inferred,disabled:loc.disabled,iconOnly:loc.iconOnly,
              inViewport:loc.inViewport,visible:loc.visible,occluded:loc.occluded,inShadow:loc.inShadow,
              ...(loc.frame?{frame:loc.frame,inFrame:true}:{})},
              candidates:(loc.candidates||[]).slice(0,8),candidateCount:(loc.candidates||[]).length,...meta()}
          }else if(loc.visible===false||!loc.rect||loc.rect.width<=0||loc.rect.height<=0)
            result={ok:false,code:'not_visible',layer:'automation',stage:'click',retryable:false,
              error:'matched element is not visible; not clicking blind',candidates:(loc.candidates||[]).slice(0,8),...meta()}
          else if(loc.disabled)
            result={ok:false,code:'element_disabled',layer:'automation',stage:'click',retryable:true,
              error:'matched element is disabled (submit buttons often enable only after typing); type first, then click',
              inferred:loc.inferred,candidates:(loc.candidates||[]).slice(0,8),...meta()}
          else if(loc.occluded&&!d.allowOccluded)
            result={ok:false,code:'occluded',layer:'automation',stage:'click',retryable:true,
              error:'matched element is still covered at its center after scrolling all '
                +'scrollable ancestors and shifting to avoid the occluder; close the overlay, '
                +'scroll its container (scroll{targetSelector:<target>,to:"top"} or '
                +'container:"largest"), or pass allowOccluded:true',
              occluder:loc.occluder||null,reveal:loc.reveal||null,rect:loc.rect,
              clippedBy:loc.clippedBy||null,...meta()}
          else if((isSubmit||SEND_RE.test(label))&&!d.allowSend)
            result={ok:false,blocked:true,code:'send_blocked',layer:'automation',stage:'click',retryable:false,reason:'发送/发布按钮默认拦截,停在发送前等确认;明确授权时传 allowSend:true',label,inferred:loc.inferred,...meta()}
          else{
            ctx.stage='click'
            // 发送确认:点击前快照(输入值/按钮状态/toast/评论文字出现次数),点击后轮询判定。
            // 只确认不重发:unconfirmed 时明确警告先 state 核对,防重复评论。
            const wantConfirm=isSubmit||d.confirmSend===true||d.confirm===true
            const snapArg={nearText:d.nearText,nearSelector:d.nearSelector,near:d.near,
              needle:d.nearValue||d.value||''}
            let before=null
            if(wantConfirm)before=await js(wc,pageScript('sendSnapshot',snapArg),ctx,'send-snapshot',6000).catch(()=>null)
            if(before&&before.ok===false&&before.code){
              // nearText/nearSelector 锚点错误(未激活/不匹配/非法 selector):
              // 点击前就停,不回退到别的输入框的发送键误发
              result={...before,...meta()}
            }else{
            if(before&&!snapArg.needle&&before.inputValue)snapArg.needle=before.inputValue
            const p=clickPoint(loc.rect,human)
            await realClick(wc,p.x,p.y,human)
            let activationInfo=null
            if(loc.activatable){
              const waited=await waitForEditor(d,loc,1800)
              activationInfo={activatable:true,activated:true,
                placeholder:loc.placeholder||'',editorMounted:!!waited.editor,
                ...(waited.editor?{editor:{tag:waited.editor.tag,
                  placeholder:waited.editor.placeholder||loc.placeholder||'',
                  rect:waited.editor.rect}}:
                  {warning:'placeholder zone clicked but no editor mounted yet; run state to check inputs'})}
            }
            let sendConfirmation=null
            if(wantConfirm&&before){
              ctx.stage='send-confirm'
              for(const wait of [500,700,1100,1600]){
                await sleep(Math.min(wait,Math.max(0,ctx.deadline-Date.now())))
                const after=await js(wc,pageScript('sendSnapshot',snapArg),ctx,'send-snapshot',6000).catch(()=>null)
                if(!after)continue
                sendConfirmation=judgeSendConfirmation(before,after)
                if(sendConfirmation.confirmed)break
                if(Date.now()>ctx.deadline-500)break
              }
              if(!sendConfirmation)sendConfirmation={confirmed:false,signals:[],
                warning:'send unconfirmed: do NOT retry blindly (duplicate comment risk); run state to verify first'}
            }else if(wantConfirm&&!before){
              // 快照失败不假报成功:明确 unconfirmed,调用方先 state 核对
              sendConfirmation={confirmed:false,signals:[],snapshotFailed:true,
                warning:'send unconfirmed (snapshot failed): do NOT retry blindly (duplicate comment risk); run state to verify first'}
              await sleep(Math.min(human?rand(500,1100):400,Math.max(0,ctx.deadline-Date.now())))
            }else{
              await sleep(Math.min(human?rand(500,1100):400,Math.max(0,ctx.deadline-Date.now())))
            }
            const unconfirmed=!!(sendConfirmation&&!sendConfirmation.confirmed)
            result={ok:!(unconfirmed&&d.requireConfirm),tag:loc.tag,text:label.slice(0,60),score:loc.score,
              matchedField:loc.matchedField,inferred:loc.inferred,iconOnly:loc.iconOnly,
              ...(activationInfo||{}),
              inShadow:loc.inShadow,...(loc.frame?{frame:loc.frame,inFrame:true}:{}),clickedAt:{x:Math.round(p.x),y:Math.round(p.y)},
              coordinateSystem:core.COORDINATE_SYSTEM,
              ...(sendConfirmation?{sendConfirmation,confirmed:sendConfirmation.confirmed}:{}),
              ...(unconfirmed?{code:d.requireConfirm?'send_unconfirmed':undefined,
                retryable:false,warning:sendConfirmation.warning}:{}),
              ...meta()}
            if(result.code===undefined)delete result.code
            }
          }
        }
      }
      else if(action==='coordinateClick'){
        ctx.stage='coordinate-click'
        const vp=await getViewport()
        const p=toViewportPoint(d,{viewportWidth:vp.width,viewportHeight:vp.height,
          scrollX:vp.scrollX,scrollY:vp.scrollY}) // screenshot 坐标必须显式传 screenshotScale,不拿 DPR 猜
        if(p.x<0||p.y<0||p.x>=vp.width||p.y>=vp.height)
          throw invalid(action,`coordinate (${p.x},${p.y}) outside viewport ${vp.width}x${vp.height} CSS px`,
            {examples:[{action:'coordinateClick',x:Math.round(vp.width/2),y:Math.round(vp.height/2)}],
             fields:{x:'0..viewport.width',y:'0..viewport.height'}})
        await realClick(wc,p.x,p.y,human)
        await sleep(Math.min(human?rand(500,1100):400,Math.max(0,ctx.deadline-Date.now())))
        result={ok:true,clickedAt:{x:p.x,y:p.y},coordinateSystem:p.coordinateSystem,
          inputCoordinate:p.input,conversion:p.conversion,...meta()}
      }
      else if(action==='fill'||action==='type'){
        ctx.stage=action
        const preview=!!(d.preview||d.dryRun)
        const value=String(d.value??(d.selector?d.text:'')??'')
        let loc=await locate({...d,prioritizeEditable:true})
        if(!loc.ok)result={...loc,...meta()}
        else if(preview)
          result={ok:true,preview:true,ambiguous:!!loc.ambiguous,
            hit:{tag:loc.tag,editable:!!loc.editable,placeholder:loc.placeholder,value:loc.value,
              activatable:!!loc.activatable,
              ...(loc.activatable?{activation:'click',willActivate:true,
                activatableBasis:loc.activatableBasis,
                note:'preview only: no click/input performed; non-preview will click this placeholder zone, wait for the editor to mount, then type'}:{}),
              rect:loc.rect,visible:loc.visible,occluded:loc.occluded},
            candidates:(loc.candidates||[]).slice(0,8),...meta()}
        else if(!loc.editable&&!loc.activatable)result={ok:false,code:'not_editable',layer:'automation',stage:action,retryable:false,error:'element is not editable: '+loc.tag+'; run state to see inputs (click-to-activate placeholder zones are listed with activatable:true)',...meta()}
        else if(loc.disabled)
          result={ok:false,code:'element_disabled',layer:'automation',stage:action,retryable:true,
            error:'matched input is disabled; not typing blind',...meta()}
        else if(loc.visible===false||loc.occluded&&!d.allowOccluded)
          result={ok:false,code:loc.visible===false?'not_visible':'occluded',layer:'automation',stage:action,
            retryable:loc.visible!==false,
            error:'matched input is '+(loc.visible===false?'not visible'
              :'still covered at its center after scrolling all scrollable ancestors and '
               +'shifting to avoid the occluder')+'; not typing blind. '
              +'Try scroll{targetSelector:<input>,to:"top"} / container:"largest", '
              +'close the overlay, then retry',
            occluder:loc.occluder||null,reveal:loc.reveal||null,rect:loc.rect,
            clippedBy:loc.clippedBy||null,...meta()}
        else{
          let activation=null
          if(loc.activatable&&!loc.editable){
            // 点击激活型懒挂载:先真实点击占位区,等编辑器挂载,再走正常输入校验;
            // 编辑器没挂载/挂载出多个接近候选时停下报错,绝不盲打。
            activation={placeholder:loc.placeholder||'',rect:loc.rect,
              activatableBasis:loc.activatableBasis}
            const ap=clickPoint(loc.rect,human)
            await realClick(wc,ap.x,ap.y,human)
            const waited=await waitForEditor(d,loc,3500)
            if(waited.ambiguous)
              result={ok:false,code:'ambiguous_match',layer:'automation',stage:'activate',
                retryable:false,activated:true,activation,
                error:'multiple editors mounted near the placeholder zone; pass index or a more specific selector/text, not typing blind',
                candidates:waited.candidates,...meta()}
            else if(!waited.editor)
              result={ok:false,code:'editor_not_mounted',layer:'automation',stage:'activate',
                retryable:true,activated:true,activation,
                error:'clicked the placeholder zone ("'+activation.placeholder
                  +'") but no editor mounted within the wait; run state to check inputs, '
                  +'or coordinateClick the zone and retry type',
                candidates:(waited.poll&&waited.poll.candidates||[]).slice(0,8),...meta()}
            else if(waited.editor.visible===false||waited.editor.disabled
              ||(waited.editor.occluded&&!d.allowOccluded))
              result={ok:false,code:waited.editor.disabled?'element_disabled'
                  :(waited.editor.visible===false?'not_visible':'occluded'),
                layer:'automation',stage:'activate',retryable:true,
                activated:true,activation,
                error:'editor mounted after activation but is not typeable (disabled/hidden/covered); not typing blind',
                candidates:[waited.editor],...meta()}
            else loc={...waited.editor,
              placeholder:waited.editor.placeholder||activation.placeholder}
          }
          if(!result){
          const p=clickPoint(loc.rect,human)
          await realClick(wc,p.x,p.y,human) // 真实点击聚焦
          await sleep(Math.min(human?rand(220,520):120,Math.max(0,ctx.deadline-Date.now())))
          // loc.value 已按占位规则清洗:占位文本不算内容,不会触发清空误删首字
          if(action==='fill'&&loc.value){ // 清空已有真实内容:全选+退格,真实按键
            await pressKey(wc,'A',['control']);await sleep(rand(80,200))
            await pressKey(wc,'Backspace');await sleep(rand(120,320))
          }
          if(action==='type')await pressKey(wc,'End',['control']) // 追加到末尾,不插进已有内容中间
          if(d.mode==='paste')await pasteText(wc,value)
          else await typeText(wc,value,human,ctx)
          await sleep(Math.min(human?rand(300,700):200,Math.max(0,ctx.deadline-Date.now())))
          let after=await js(wc,pageScript('read',{...d,valueLimit:4000}),ctx,'read-back',8000).catch(()=>({ok:false}))
          let got=after.ok?String(after.value||''):''
          let raw=after.ok?String(after.rawValue??got):''
          if(value&&!got.includes(value.slice(0,Math.min(200,value.length)))){
            // 激活后占位文字变化/编辑器 blur 卸载时原定位读不回:按 state inputs
            // 里含已输入文字的编辑器兜底校验,不把已输入成功误报 verify_failed
            try{const st=await js(wc,pageScript('state',{}),ctx,'read-back-state',6000)
              const hit=(st.inputs||[]).find(i=>i.editable&&String(i.value||'')
                .includes(value.slice(0,Math.min(200,value.length)))
                &&(i.placeholder===loc.placeholder||(i.rect&&loc.rect
                  &&Math.abs((i.rect.y+i.rect.height/2)-(loc.rect.y+loc.rect.height/2))<=160)))
              if(hit){after={ok:true,value:hit.value,rawValue:hit.rawValue,
                placeholder:hit.placeholder};got=String(hit.value||'');
                raw=String(hit.rawValue??got)}}catch{}}
          // 输入前是纯占位、输入后占位前缀仍挂在 raw 前面时,只剥确切的占位前缀
          if(loc.placeholderOnly&&loc.placeholder&&raw.startsWith(loc.placeholder)&&got===raw)
            got=raw.slice(loc.placeholder.length)
          const ok=value===''?got.trim()===''
            :action==='type'?(value.length<=4000?got.includes(value):got.includes(value.slice(0,200))&&got.includes(value.slice(-200)))
            :(got.trim()===value.trim()||(value.length>4000&&got.startsWith(value.slice(0,200))&&got.endsWith(value.slice(-200))))
          result={ok,value:got.slice(0,500),valueLength:got.length,rawValue:raw.slice(0,500),
            placeholder:after.placeholder||loc.placeholder||'',typed:value.slice(0,500),typedLength:value.length,
            inShadow:loc.inShadow,
            ...(activation?{activated:true,activation}:{}),
            ...(ok?{}:{code:'verify_failed',layer:'automation',stage:action,retryable:true,error:'输入后校验未通过,内容未完整进入输入框'}),...meta()}
          }
        }
      }
      else if(action==='keyboard'||action==='key'){
        ctx.stage='keyboard'
        const keys=Array.isArray(d.keys)?d.keys:[d.key].filter(Boolean)
        if(!keys.length)throw invalid(action,'keyboard needs key or keys',{examples:[{action:'keyboard',key:'Enter'},{action:'keyboard',keys:['Control+A']}]})
        for(const k of keys){
          ctx.check('keyboard')
          const parts=String(k).split('+')
          const mods=parts.slice(0,-1).map(s=>s.toLowerCase()==='ctrl'?'control':s.toLowerCase())
          await pressKey(wc,parts[parts.length-1],mods)
          if(human)await sleep(rand(120,340))
        }
        result={ok:true,keys,...meta()}
      }
      else if(action==='scroll'){
        ctx.stage='scroll'
        const vp=await getViewport()
        const parsed=parseScroll({...d,_viewportWidth:vp.width,_viewportHeight:vp.height})
        const targetArg={selector:parsed.selector,text:parsed.text,
          targetSelector:parsed.targetSelector,targetText:parsed.targetText,
          container:parsed.container,atX:parsed.atX,atY:parsed.atY}
        const locator=parsed.selector||parsed.text||parsed.targetSelector
          ||parsed.targetText||parsed.container
          ||(parsed.atX!=null?`at(${parsed.atX},${parsed.atY})`:null)
        const hasTarget=!!locator&&parsed.container!=='page'
        const before=await js(wc,pageScript('scrollInfo',targetArg),ctx,'scroll-info',6000)
          .catch(()=>null)
        if(hasTarget&&(!before||before.found===false))
          result={ok:false,code:before?.code||'not_found',layer:before?.layer||'automation',
            stage:before?.stage||'scroll',
            retryable:before?.retryable!==undefined?before.retryable:false,
            error:before?.error||('scroll target not found: '+locator),
            ...(before?.selector?{selector:before.selector}:{}),
            expected:core.SCROLL_EXPECTED,...meta()}
        else{
          const bvp=before?.viewport||vp
          let point={x:Math.round(vp.width/2),y:Math.round(vp.height/2)}
          if(before?.target?.rect){const r=before.target.rect
            point={x:Math.round(Math.max(10,Math.min(vp.width-10,r.x+r.width/2))),
                   y:Math.round(Math.max(10,Math.min(vp.height-10,r.y+r.height/2)))}}
          let steps=0
          if(parsed.mode==='absolute'||parsed.mode==='edge'){
            const r=await js(wc,pageScript('scrollTo',parsed),ctx,'scroll',8000)
            if(r&&r.found===false)throw Object.assign(Error('scroll target disappeared'),{code:'not_found',retryable:false})
            if(parsed.behavior==='smooth'){ // 等平滑滚动稳定,不是固定拍脑袋 600ms
              let last=null
              for(let i=0;i<10;i++){await sleep(Math.min(200,Math.max(0,ctx.deadline-Date.now())))
                const cur=await js(wc,pageScript('scrollInfo',targetArg),ctx,'scroll-info',4000).catch(()=>null)
                const pos=cur?.target?cur.target.scrollTop:cur?.viewport?.scrollY
                if(pos!=null&&pos===last)break;last=pos}}
            steps=1
          }else if(hasTarget){
            // 指定容器也分帧小步,不对虚拟列表一次性大增量
            const dist=Math.max(Math.abs(parsed.deltaX),Math.abs(parsed.deltaY))
            steps=Math.max(1,Math.min(240,Math.ceil(dist/240)))
            let sentX=0,sentY=0
            for(let i=0;i<steps;i++){
              ctx.check('scroll')
              const nx=Math.round(parsed.deltaX*(i+1)/steps),ny=Math.round(parsed.deltaY*(i+1)/steps)
              const r=await js(wc,pageScript('scrollTo',{...parsed,deltaX:nx-sentX,deltaY:ny-sentY}),ctx,'scroll',8000)
              if(r&&r.found===false)throw Object.assign(Error('scroll target disappeared'),{code:'not_found',retryable:false})
              sentX=nx;sentY=ny
              if(i<steps-1)await sleep(steps>60?8:(human?rand(24,70):16))
            }
          }else{
            ;({steps}=await humanScroll(wc,parsed,human,ctx,point))
          }
          await sleep(Math.min(human?rand(250,600):150,Math.max(0,ctx.deadline-Date.now())))
          const after=await js(wc,pageScript('scrollInfo',targetArg),ctx,'scroll-info',6000)
            .catch(()=>null)
          const posOf=x=>x?.target?{x:x.target.scrollLeft,y:x.target.scrollTop}
            :{x:x?.viewport?.scrollX,y:x?.viewport?.scrollY}
          const bp=posOf(before),ap=posOf(after)
          const moved=!!(after&&(bp.x!==ap.x||bp.y!==ap.y))
          result={ok:true,scroll:{...parsed,steps,moved,
            resolvedFrom:after?.resolvedFrom||before?.resolvedFrom||null,
            atBoundary:(parsed.deltaX||parsed.deltaY||parsed.mode==='edge')&&after?!moved:undefined,
            ...(!moved&&(parsed.deltaX||parsed.deltaY)?{hint:'scroll did not move: already at '
              +'the boundary, or the page itself does not scroll and the content lives in an '
              +'inner container; run state to see scrollableContainers, then '
              +'scroll{container:"largest",deltaY} or scroll{targetSelector:<anchor>,to:"top"}'}:{}),
            before:{scrollX:bvp.scrollX,scrollY:bvp.scrollY,target:before?.target||null},
            after:after?{scrollX:after.viewport?.scrollX,scrollY:after.viewport?.scrollY,target:after.target}:null},
            ...viewportMeta({...vp}),...meta()}
        }
      }
      else if(action==='state')result=await getState(d)
      else if(action==='upload'){
        ctx.stage='upload'
        let selCheck=null
        if(d.selector)selCheck=await js(wc,pageScript('locate',
          {selector:d.selector,preview:true,scrollIntoView:false}),ctx,'locate',6000)
          .catch(()=>null)
        if(selCheck&&selCheck.code==='invalid_selector')
          result={...selCheck,...meta()}
        else result={...await uploadFiles(wc,d.selector,uploadFilesChecked),...meta()}
        await sleep(Math.min(800,Math.max(0,ctx.deadline-Date.now())))
      }
      else if(action==='screenshot'){
        ctx.stage='screenshot'
        const vp=await getViewport()
        const plan=screenshotPlan(d,vp)
        const attempts=[];let img=null,used=null,captureMs=0
        // 全屏 capturePage 偶发挂起(视频/GPU 繁忙、最小化窗口):逐级短超时+缩小区域降级,
        // 不干等操作预算/中继 60s;为编码与回传预留 4s,超时错误带 attempts 可观测。
        for(const step of plan){
          const remain=ctx.deadline-Date.now()
          if(remain<4500&&attempts.length)break
          const budget=Math.max(800,Math.min(step.timeoutMs,remain-4000))
          const t0=Date.now();let shotTimer
          try{
            // clip 契约是视口 CSS px,capturePage rect 是视图 DIP:悬浮 zoom≈0.5
            // 时必须乘 zoomFactor 换算,否则截错区域/降级 clip 超出视图。
            const zf=vp.zoomFactor||1
            const dipClip=step.clip?{x:Math.round(step.clip.x*zf),y:Math.round(step.clip.y*zf),
              width:Math.max(1,Math.round(step.clip.width*zf)),height:Math.max(1,Math.round(step.clip.height*zf))}:undefined
            img=await Promise.race([wc.capturePage(dipClip),
              new Promise((_,rej)=>{shotTimer=setTimeout(
                ()=>rej(new TimeoutError(action,'screenshot',Date.now()-ctx.started,ctx.timeoutMs)),budget)})])
            captureMs=Date.now()-t0;used=step
            attempts.push({attempt:step.attempt,ok:true,ms:captureMs,degraded:step.degraded,
              clip:step.clip,format:step.format})
            break
          }catch(e){
            attempts.push({attempt:step.attempt,ok:false,ms:Date.now()-t0,
              code:e.code||'capture_failed',error:String(e.message||e).slice(0,160),
              degraded:step.degraded,clip:step.clip})
            img=null
            if(e.code!=='timeout')break // 非超时错误降级无意义,直接报
          }finally{clearTimeout(shotTimer)}
        }
        if(!img){
          const last=attempts[attempts.length-1]||{}
          const err=new TimeoutError(action,'screenshot',Date.now()-ctx.started,ctx.timeoutMs)
          err.code=last.code==='timeout'?'screenshot_timeout':(last.code||'screenshot_failed')
          err.attempts=attempts;err.degraded=true;err.retryable=true
          err.message='screenshot failed after '+attempts.length+' attempt(s) in '
            +(Date.now()-ctx.started)+'ms (full capture and degraded region retries); '
            +'page may be busy/minimized, retry or pass a smaller clip'
          throw err
        }
        const clip=used.clip
        let format=used.format
        const maxWidth=used.maxWidth
        const encT0=Date.now()
        const size0=img.getSize()
        let resized=false
        if(size0.width>maxWidth){img=img.resize({width:maxWidth});resized=true}
        let quality=Math.max(30,Math.min(100,+d.quality||82))
        let buf=format==='png'?img.toPNG():img.toJPEG(quality)
        const originalBytes=buf.length;let convertedFrom=null
        // 传输预算:默认 700KB,保证旧中继(回传上限 1MB)下全屏截图 dataUrl
        // 也能回传——抖音全屏 PNG 1.2-1.4MB 曾落盘成功却回传被拒,控制端
        // 干等 60s device timeout。中继重启后可传 maxBytes 放宽。
        const maxBytes=screenshotMaxBytes(d)
        if(format==='png'&&buf.length>maxBytes){buf=img.toJPEG(82);convertedFrom='png';format='jpeg';quality=82}
        while(buf.length>maxBytes&&quality>40){quality-=15;buf=img.toJPEG(quality);convertedFrom=convertedFrom||'png';format='jpeg'}
        while(buf.length>maxBytes&&img.getSize().width>320){
          img=img.resize({width:Math.max(320,Math.round(img.getSize().width*0.8))});resized=true
          buf=img.toJPEG(Math.max(40,quality));format='jpeg'}
        const encodeMs=Date.now()-encT0
        const size=img.getSize()
        const mime=format==='png'?'image/png':'image/jpeg'
        const ext=format==='png'?'png':'jpg'
        const dir=path.join(home,'automation-shots');fs.mkdirSync(dir,{recursive:true})
        const file=path.join(dir,Date.now()+'-'+crypto.randomUUID().slice(0,8)+'.'+ext)
        fs.writeFileSync(file,buf)
        const includeImage=d.includeImage!==false&&d.image!==false
        const scale=vp.width?Math.round((size.width/(clip?clip.width:vp.width))*1000)/1000:vp.devicePixelRatio
        result={ok:true,file,path:file,format,convertedFrom,originalBytes,
          originalSize:size0,resized,clip,degraded:!!used.degraded,
          ...(used.degraded?{degradedReason:used.reason}:{}),
          attempts,captureMs,encodeMs,maxBytes,transportBytes:buf.length,
          image:includeImage?{mime,width:size.width,height:size.height,bytes:buf.length,
            dataUrl:'data:'+mime+';base64,'+buf.toString('base64')}:undefined,
          ...viewportMeta({...vp}),screenshotScale:scale,imageWidth:size.width,imageHeight:size.height,
          coordinateMapping:core.screenshotMapping({imageWidth:size.width,imageHeight:size.height,viewport:vp,clip}),...meta()}
      }
      else if(action==='stopBeforePublish'){
        result={ok:true,stopped:true,state:await getState(),...meta()}
      }
      else throw invalid(action,'unknown action: '+action,{actions:ACTIONS,hint:'send {action:"help"} for the full contract'})
      lastActionAt=Date.now()
      log({member:m.code,action,tabId:tab.id,url:wc.isDestroyed()?'':wc.getURL(),ok:result?.ok!==false,
        ...(action==='screenshot'?{captureMs:result?.captureMs,encodeMs:result?.encodeMs,
          bytes:result?.transportBytes,format:result?.format,degraded:!!result?.degraded,
          attempts:result?.attempts?.length,file:result?.file?path.basename(result.file):undefined}:{})})
      return result
      }finally{if(finishAutomation)finishAutomation(entry)}
  }
  return async function execute(d,scope){
    const queuedAt=Date.now()
    const action=d?.action
    // help 不需要成员、不打开窗口
    if(action==='help')return helpDoc()
    const timeoutMs=timeoutBudget(d||{},action||'')
    const ctx={action,started:queuedAt,timeoutMs,deadline:queuedAt+timeoutMs,stage:'validate',queueWaitMs:0,
      check(stage){if(stage)this.stage=stage
        if(Date.now()>this.deadline)throw new TimeoutError(action,this.stage,Date.now()-this.started,timeoutMs)}}
    try{
      if(!d||typeof d!=='object')throw invalid(action,'command must be a JSON object',{hint:'send {action:"help"}'})
      if(!ACTIONS.includes(action))
        throw invalid(action,'unknown action: '+action,{actions:ACTIONS,hint:'send {action:"help"} for the full contract'})
      // 参数校验全部在打开窗口之前:坏参数不产生新窗口/新标签/副作用
      if(action==='scroll')parseScroll(d)
      if(action==='coordinateClick'){
        if(String(d.coordinateSpace||d.space||'viewport')==='screenshot'
          &&!(+d.screenshotScale>0)&&!(+d.scale>0)&&!(+d.screenshotWidth>0)&&!(+d.imageWidth>0))
          throw invalid(action,'screenshot coordinates need screenshotWidth/screenshotHeight from the screenshot result image (preferred) or explicit screenshotScale',
            {examples:[{action:'coordinateClick',x:640,y:480,coordinateSpace:'screenshot',screenshotWidth:1600,screenshotHeight:1000}]})
        toViewportPoint(d,{viewportWidth:1,viewportHeight:1})}
      if(action==='click'&&!d.selector&&!d.text&&!d.label&&!d.aria&&d.intent!=='submit'&&!d.submit)
        throw invalid(action,'click needs text, selector, or intent:"submit"',
          {examples:[{action:'click',text:'关注'},{action:'click',text:'关注',exact:true},
            {action:'click',selector:'button.primary'},
            {action:'click',intent:'submit',nearText:'说点什么',allowSend:true,confirmSend:true}]})
      if((action==='fill'||action==='type')&&!d.selector&&!d.text&&!d.label&&!d.aria)
        throw invalid(action,action+' needs text or selector',
          {examples:[{action,text:'关注'},{action,text:'关注',exact:true},{action,selector:'button.primary'}]})
      if((action==='fill'||action==='type')&&d.value==null&&!(d.selector&&d.text!=null))
        throw invalid(action,action+' needs value (text is the locator when no selector)',
          {examples:[{action,text:'说点什么',value:'你好'},{action,selector:'textarea',value:'你好'}]})
      if(action==='keyboard'||action==='key'){
        const keys=Array.isArray(d.keys)?d.keys:[d.key].filter(Boolean)
        if(!keys.length||keys.some(k=>typeof k!=='string'||!k.trim()))
          throw invalid(action,'keyboard needs key or keys',{examples:[{action:'keyboard',key:'Enter'},{action:'keyboard',keys:['Control+A']}]})}
      if(action==='screenshot'){
        const f=String(d.format||'png').toLowerCase()
        if(!['png','jpeg','jpg'].includes(f))throw invalid(action,'screenshot format must be png|jpeg',
          {examples:[{action:'screenshot',format:'jpeg',quality:82}]})
        if(d.clip!=null){const c=d.clip
          if(typeof c!=='object'||!(+c.width>0)||!(+c.height>0)||+c.width>20000||+c.height>20000)
            throw invalid(action,'screenshot clip needs positive width/height (<=20000)',
              {examples:[{action:'screenshot',clip:{x:0,y:0,width:800,height:600}}]})}}
      if(action==='setMode'||action==='windowMode'){
        const mode=d.mode||d.windowMode||d.value
        if(!['front','float','button'].includes(mode))
          throw invalid(action,'setMode mode must be front|float',{examples:[{action:'setMode',mode:'float'}]})}
      if(action==='goto'&&!/^https?:\/\//i.test(String(d.url||'')))
        throw invalid(action,'goto needs an http(s) url',{examples:[{action:'goto',url:'https://example.com/'}]})
      if((action==='open'||action==='newTab')&&d.url!=null&&d.url!==''&&!/^https?:\/\//i.test(String(d.url)))
        throw invalid(action,'open url must be http(s) when given',{examples:[{action:'open',url:'https://example.com/'}]})
      if(action==='activateTab'&&!d.tabId)
        throw invalid(action,'activateTab needs tabId from tabs/open result',
          {examples:[{action:'activateTab',tabId:'<tabId>'}]})
      if(action==='upload'&&(!Array.isArray(d.files)||!d.files.length))
        throw invalid(action,'upload needs files[]',{examples:[{action:'upload',files:['C:/whitelisted/a.png']}]})
      if(scope?.type==='member'&&(d.member==null||String(d.member).trim()===''))
        d={...d,member:scope.member}
      const READONLY=['state','screenshot','tabs','stopBeforePublish','activateTab']
      const run=async()=>{
        // 排队等待不吃操作预算:真正开始执行时重置截止
        ctx.queueWaitMs=Date.now()-queuedAt
        ctx.started=Date.now();ctx.deadline=ctx.started+timeoutMs
        return executeInner(d,scope,ctx)}
      // 写操作按成员串行(防并发指令互相切标签/抢输入),读操作不排队
      const result=READONLY.includes(action)?await run():await enqueue(String(d.member||'default'),run)
      return {...result,elapsedMs:Date.now()-queuedAt,
        ...(ctx.queueWaitMs>50?{queueWaitMs:ctx.queueWaitMs}:{})}
    }catch(e){
      log({member:d?.member,action,ok:false,error:String(e.message||e),
        ...(e.code?{code:e.code}:{}),...(e.attempts?{attempts:e.attempts}:{}),
        elapsedMs:Date.now()-queuedAt})
      return {ok:false,error:String(e.message||e),
        code:e.code||'automation_error',layer:e.layer||'automation',
        stage:e.stage||ctx.stage||'validate',
        ...(e.expected?{expected:e.expected}:{}),
        ...(e.candidates?{candidates:e.candidates}:{}),
        ...(e.attempts?{attempts:e.attempts,degraded:!!e.degraded}:{}),
        ...(ctx.typedCount?{typedCount:ctx.typedCount,mayHaveExecuted:true}:{}),
        retryable:e.retryable!==undefined?e.retryable:e.code!=='invalid_params',
        elapsedMs:Date.now()-queuedAt,timeoutMs}
    }
  }
}
function startAutomation(deps){
  const execute=createExecutor(deps)
  const token=crypto.randomBytes(24).toString('hex')
  const server=http.createServer((req,res)=>{
    const reply=(code,obj)=>{res.writeHead(code,{'content-type':'application/json'});res.end(JSON.stringify(obj))}
    if(req.method==='GET'&&req.url==='/help')return reply(200,helpDoc())
    if(req.method!=='POST'||req.url!=='/command')return reply(404,{ok:false,error:'not found',hint:'POST /command or GET /help'})
    if(req.headers['x-automation-token']!==token)return reply(403,{error:'forbidden'})
    let body=''
    req.on('data',c=>{body+=c;if(body.length>1e6){reply(413,{ok:false,code:'too_large',error:'command body exceeds 1MB'});req.destroy()}})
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
module.exports={startAutomation,createExecutor,insideWhitelist,pageScript}
