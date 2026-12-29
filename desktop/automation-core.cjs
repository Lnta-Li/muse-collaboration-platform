'use strict'
// 自动化接口统一契约层(纯逻辑,可单测):参数校验/坐标/匹配/占位/超时/文档。
// 主坐标系:视口 CSS 像素(viewport-css-px),原点为当前标签视口左上角。
// click rect、coordinateClick、screenshot clip、scroll 增量全部使用它;
// screenshot 图片像素 = 视口 CSS 像素 * screenshotScale(state/screenshot 返回换算)。
const COORDINATE_SYSTEM='viewport-css-px'
const ACTIONS=['help','open','newTab','goto','tabs','activateTab','closeTab','click','coordinateClick',
 'fill','type','keyboard','key','scroll','state','screenshot','upload','sessionStart','begin',
 'sessionEnd','done','stop','setMode','windowMode','stopBeforePublish','publish']
const isNum=v=>typeof v==='number'&&Number.isFinite(v)
const num=v=>(typeof v==='string'&&v.trim()!==''&&Number.isFinite(+v))?+v:(isNum(v)?v:NaN)
function invalid(action,message,expected){
  const e=new Error(message);e.code='invalid_params';e.action=action;e.expected=expected;e.retryable=false;return e
}
const SCROLL_EXPECTED={
  examples:[{action:'scroll',deltaY:600},{action:'scroll',direction:'down',amount:600},
    {action:'scroll',direction:'down',pages:1},{action:'scroll',x:0,y:1200},
    {action:'scroll',selector:'.feed',deltaY:800},{action:'scroll',text:'评论区',deltaY:400},
    {action:'scroll',container:'largest',deltaY:800},
    {action:'scroll',targetSelector:'input[placeholder*="标题"]',to:'top'},
    {action:'scroll',atX:600,atY:400,deltaY:-600}],
  fields:{deltaX:'横向增量(CSS px,可负)',deltaY:'纵向增量(CSS px,可负,正=向下)',
    dx:'deltaX 别名',dy:'deltaY 别名',direction:'up|down|left|right',
    amount:'配合 direction 的像素数,默认 600',pages:'配合 direction 的页数(按视口高/宽换算)',
    x:'绝对横向位置(CSS px,容器/页面坐标)',y:'绝对纵向位置(CSS px,容器/页面坐标)',
    to:'top|bottom 滚到目标容器顶/底(与 delta/direction/x/y 不能混传;标题在内层容器顶部时先 to:"top")',
    selector:'目标滚动容器 CSS 选择器;命中元素本身不可滚时自动滚其最近可滚祖先(结果 target.resolvedFrom 说明)',
    text:'目标容器可见文字(与 selector 二选一);同上自动解析可滚祖先',
    targetSelector:'锚点元素选择器:滚包含该元素的最近可滚祖先容器(如标题输入框所在的内层滚动区)',
    targetText:'锚点元素可见文字/占位:同 targetSelector,按文字找锚点',
    container:'largest=页面最大内层可滚容器(创作中心类整页不滚、内层滚时用);page=整页窗口',
    atX:'视口 CSS px 横坐标:滚该点下方最内层可滚容器(与 atY 成对)',
    atY:'视口 CSS px 纵坐标:同 atX',
    behavior:'auto|smooth|instant(默认 auto,分帧执行)',human:'拟人节奏,默认 true',
    note:'direction 与 deltaX/deltaY、x/y、to 不能混传;amount/pages 必须配合 direction 且二选一;'
      +'selector/text/targetSelector/targetText/container/atX+atY 目标定位只能选一种;'
      +'先 state 看 scrollableContainers 发现内层容器,再按 descriptor 的 selector 滚;'
      +'结果含 moved/atBoundary 与 target 描述符,moved:false 多为已到边界或滚错容器'}}
function parseScroll(d={}){
  const behavior=d.behavior==null?'auto':String(d.behavior)
  if(!['auto','smooth','instant'].includes(behavior))
    throw invalid('scroll','scroll behavior must be auto|smooth|instant',SCROLL_EXPECTED)
  let deltaX=num(d.deltaX??d.dx),deltaY=num(d.deltaY??d.dy)
  const hasDelta=Number.isFinite(deltaX)||Number.isFinite(deltaY)
  let x=num(d.x),y=num(d.y)
  const hasAbs=Number.isFinite(x)||Number.isFinite(y)
  // 目标定位只能选一种:容器本身(selector/text)、锚点祖先(target*)、
  // 最大内层容器/整页(container)、视口点下容器(atX/atY)。混传直接报错。
  const targetKinds=[d.selector?'selector':null,d.text?'text':null,
    d.targetSelector?'targetSelector':null,d.targetText?'targetText':null,
    d.container!=null?'container':null,
    (d.atX!=null||d.atY!=null)?'at':null].filter(Boolean)
  if(targetKinds.length>1)
    throw invalid('scroll','scroll target locators are mutually exclusive: '+targetKinds.join('+'),SCROLL_EXPECTED)
  let container=null
  if(d.container!=null){
    container=String(d.container).toLowerCase()
    if(!['largest','page'].includes(container))
      throw invalid('scroll','scroll container must be largest|page',SCROLL_EXPECTED)}
  let atX=null,atY=null
  if(d.atX!=null||d.atY!=null){
    atX=num(d.atX);atY=num(d.atY)
    if(!Number.isFinite(atX)||!Number.isFinite(atY)||atX<0||atY<0||atX>20000||atY>20000)
      throw invalid('scroll','scroll atX/atY must be a viewport point pair (CSS px, >=0)',SCROLL_EXPECTED)}
  let to=null
  if(d.to!=null){
    to=String(d.to).toLowerCase()
    if(!['top','bottom'].includes(to))
      throw invalid('scroll','scroll to must be top|bottom',SCROLL_EXPECTED)
    if(hasDelta||hasAbs||d.direction!=null)
      throw invalid('scroll','scroll to cannot be combined with deltaX/deltaY, direction or x/y',SCROLL_EXPECTED)}
  // 参数冲突不静默吞掉:混传直接报错并给正确格式,避免滚错方向/位置还报 ok
  if(d.direction!=null&&(hasDelta||hasAbs))
    throw invalid('scroll','scroll direction cannot be combined with deltaX/deltaY or x/y',SCROLL_EXPECTED)
  if(d.direction==null&&(d.amount!=null||d.pages!=null))
    throw invalid('scroll','scroll amount/pages need direction',SCROLL_EXPECTED)
  if(d.amount!=null&&d.pages!=null)
    throw invalid('scroll','scroll amount and pages are mutually exclusive',SCROLL_EXPECTED)
  if(hasDelta&&hasAbs)
    throw invalid('scroll','scroll delta and absolute x/y are mutually exclusive',SCROLL_EXPECTED)
  if(d.direction!=null){
    const dir=String(d.direction).toLowerCase()
    if(!['up','down','left','right'].includes(dir))
      throw invalid('scroll','scroll direction must be up|down|left|right',SCROLL_EXPECTED)
    let amount=num(d.amount)
    const pages=num(d.pages)
    if(Number.isFinite(pages)){
      if(pages<=0||pages>20)throw invalid('scroll','scroll pages must be in (0,20]',SCROLL_EXPECTED)
      amount=pages*(d._viewportHeight||800)
      if(dir==='left'||dir==='right')amount=pages*(d._viewportWidth||1200)
    }
    if(!Number.isFinite(amount))amount=600
    if(amount<0)throw invalid('scroll','scroll amount must be >= 0; use direction for sign',SCROLL_EXPECTED)
    if(dir==='down')deltaY=amount;else if(dir==='up')deltaY=-amount
    else if(dir==='right')deltaX=amount;else deltaX=-amount
  }
  for(const [k,v] of [['deltaX',deltaX],['deltaY',deltaY],['x',x],['y',y]])
    if(v!=null&&!Number.isNaN(v)&&Math.abs(v)>200000)
      throw invalid('scroll',`scroll ${k} out of range`,SCROLL_EXPECTED)
  if((d.deltaX!=null&&!Number.isFinite(num(d.deltaX)))||(d.deltaY!=null&&!Number.isFinite(num(d.deltaY)))||
     (d.dx!=null&&!Number.isFinite(num(d.dx)))||(d.dy!=null&&!Number.isFinite(num(d.dy)))||
     (d.x!=null&&!Number.isFinite(num(d.x)))||(d.y!=null&&!Number.isFinite(num(d.y)))||
     (d.amount!=null&&!Number.isFinite(num(d.amount)))||(d.pages!=null&&!Number.isFinite(num(d.pages))))
    throw invalid('scroll','scroll numeric parameters must be numbers',SCROLL_EXPECTED)
  if(!hasDelta&&!hasAbs&&d.direction==null&&!to)deltaY=600 // 旧调用兼容:无参默认向下 600
  return {mode:to?'edge':(hasAbs&&!hasDelta&&d.direction==null?'absolute':'delta'),
    deltaX:Number.isFinite(deltaX)?deltaX:0,deltaY:Number.isFinite(deltaY)?deltaY:0,
    x:Number.isFinite(x)?x:null,y:Number.isFinite(y)?y:null,to,
    selector:d.selector?String(d.selector):null,text:d.text?String(d.text):null,
    targetSelector:d.targetSelector?String(d.targetSelector):null,
    targetText:d.targetText?String(d.targetText):null,
    container,atX,atY,
    behavior:behavior==='instant'?'auto':behavior}
}
function normalizeText(s){return String(s||'').replace(/\s+/g,' ').trim().toLowerCase()}
// fields: {text,aria,title,placeholder,value,role,tag}
function scoreCandidate(fields,query,opts={}){
  const q=normalizeText(query);if(!q)return -1
  let best=-1,bestField=null
  for(const f of ['text','aria','title','placeholder','value']){
    const v=normalizeText(fields[f]);if(!v)continue
    let s=-1
    if(v===q)s=100;else if(!opts.exact&&v.startsWith(q))s=80;else if(!opts.exact&&v.includes(q))s=60
    if(s>best){best=s;bestField=f}
  }
  if(best<0)return -1
  if(!opts.exact){ // exact 只认全等,不用角色加分打破平局静默选边
    if(opts.role&&fields.role===opts.role)best+=15
    if(fields.tag==='BUTTON'||fields.role==='button')best+=5}
  return {score:best,field:bestField}
}
// candidates 已按 score 降序;返回 {hit} 或 {error,code,candidates}
function pickCandidate(candidates,opts={}){
  const list=(candidates||[]).filter(c=>c&&c.score>=0)
  if(!list.length)return {error:opts.exact?'no exact match':'element not found',code:'not_found',candidates:[]}
  const index=opts.index!=null?Number(opts.index):(opts.nth!=null?Number(opts.nth):null)
  if(index!=null){
    if(!Number.isInteger(index)||index<0||index>=list.length)
      return {error:`index ${opts.index??opts.nth} out of range (0..${list.length-1})`,code:'invalid_params',candidates:list}
    return {hit:list[index],candidates:list}
  }
  const top=list[0],second=list[1]
  if(second&&!opts.allowAmbiguous&&!opts.first){
    const tie=opts.exact?second.score>=top.score:(top.score-second.score<=10&&second.score>=60)
    if(tie)return {error:'ambiguous match: multiple candidates score too close; pass exact:true, index, or a more specific selector/text',
      code:'ambiguous_match',candidates:list.slice(0,8)}
  }
  return {hit:top,candidates:list}
}
// 占位文本清理:只在真实值与占位完全相等时视为空,绝不按长度盲删首字。
function cleanEditableValue(raw,placeholder){
  const value=raw==null?'':String(raw),ph=placeholder==null?'':String(placeholder)
  if(ph&&value.trim()===ph.trim())return {value:'',rawValue:value,placeholder:ph,placeholderOnly:true}
  return {value,rawValue:value,placeholder:ph,placeholderOnly:false}
}
// 截图坐标映射(纯逻辑):返回图片像素 -> 视口 CSS 像素的完整换算。
// 实测(Electron 45,WebContentsView 偏移+zoom 0.5~2):CDP Input 坐标就是
// 视口 CSS 像素,精确命中;capturePage 图片 = 视图 DIP 尺寸(与 zoom 无关),
// 再经 maxWidth/maxBytes 缩放。偏位来自拿图片像素当 CSS 像素、或用 state
// 的预估 scale(不含 maxBytes 缩放与降级裁剪偏移)。故 screenshot 结果必须
// 带本映射,coordinateClick 接受图片宽高直接推导,不要求调用方自己算 scale。
function screenshotMapping(o={}){
  const iw=+o.imageWidth||0,ih=+o.imageHeight||0
  const vp=o.viewport||{}
  const clip=o.clip&&+o.clip.width>0&&+o.clip.height>0
    ?{x:+o.clip.x||0,y:+o.clip.y||0,width:+o.clip.width,height:+o.clip.height}:null
  const regionW=clip?clip.width:(+vp.width||0),regionH=clip?clip.height:(+vp.height||0)
  const cssPerImagePxX=iw&&regionW?regionW/iw:0
  const cssPerImagePxY=ih&&regionH?regionH/ih:cssPerImagePxX
  return {imageWidth:iw,imageHeight:ih,
    viewportCss:{width:+vp.width||0,height:+vp.height||0},
    clip,originCss:{x:clip?clip.x:0,y:clip?clip.y:0},
    regionCss:{width:regionW,height:regionH},
    cssPerImagePxX:Math.round(cssPerImagePxX*1e6)/1e6,
    cssPerImagePxY:Math.round(cssPerImagePxY*1e6)/1e6,
    imagePxPerCssPx:cssPerImagePxX?Math.round((1/cssPerImagePxX)*1000)/1000:0,
    howToClick:'在返回图片上读目标像素 (px,py) 后:coordinateClick{x:px,y:py,coordinateSpace:"screenshot",'
      +'screenshotWidth:'+iw+',screenshotHeight:'+ih
      +(clip?',screenshotClip:{x:'+clip.x+',y:'+clip.y+',width:'+clip.width+',height:'+clip.height+'}':'')
      +'};或用 normalized 比例 x=px/'+iw+'。不要拿预览图的显示尺寸猜像素,也不要用 state 的预估 screenshotScale 换算本图'}
}
// frame 选择(纯逻辑):按 index / url 子串 / name 选子 frame;多命中报歧义不猜。
function pickFrame(frames,query={}){
  const list=(frames||[]).filter(f=>f&&!f.isMain)
  const idx=query.frameIndex!=null?Number(query.frameIndex)
    :(typeof query.frame==='number'?query.frame:null)
  if(idx!=null){
    const hit=(frames||[])[idx]
    if(!hit)return {error:'frameIndex '+idx+' out of range (0..'+((frames||[]).length-1)+')',
      code:'frame_not_found',frames:frames||[]}
    return {hit}}
  const q=String(query.frameUrl||query.frame||'').trim().toLowerCase()
  if(!q)return {error:'frame query empty: pass frameUrl substring or frameIndex from state.frames',
    code:'frame_not_found',frames:frames||[]}
  const hits=list.filter(f=>String(f.url||'').toLowerCase().includes(q)
    ||String(f.name||'').toLowerCase()===q)
  if(!hits.length)return {error:'no subframe matches "'+q+'"; run state to list frames',
    code:'frame_not_found',frames:frames||[]}
  if(hits.length>1&&!query.allowAmbiguous)
    return {error:'multiple subframes match "'+q+'"; pass frameIndex from state.frames',
      code:'frame_ambiguous',frames:hits}
  return {hit:hits[0]}
}
// 坐标换算:统一到视口 CSS 像素
function toViewportPoint(d={},ctx={}){
  const x=num(d.x),y=num(d.y)
  if(!Number.isFinite(x)||!Number.isFinite(y))
    throw invalid(d.action||'coordinateClick','coordinateClick needs numeric x,y in viewport CSS px',
      {examples:[{action:'coordinateClick',x:320,y:240},
        {action:'coordinateClick',x:640,y:480,coordinateSpace:'screenshot',screenshotWidth:1600,screenshotHeight:1000},
        {action:'coordinateClick',x:0.5,y:0.5,coordinateSpace:'normalized'}],
       fields:{x:'横坐标',y:'纵坐标',coordinateSpace:'viewport(默认)|screenshot|page|normalized',
         screenshotWidth:'screenshot 结果 image.width(实际返回图片像素宽),与 screenshotHeight 成对,自动推导换算',
         screenshotClip:'screenshot 结果 clip(降级裁剪时图片只覆盖视口子区域,偏移由此计入)',
         screenshotScale:'旧式:截图像素/视口CSS像素,仅当手头只有 scale 时用'}})
  const space=String(d.coordinateSpace||d.space||'viewport')
  let vx=x,vy=y,note=null
  if(space==='viewport'||space==='css'||space==='viewport-css-px'){}
  else if(space==='screenshot'||space==='image'){
    const clip=d.screenshotClip||d.clip||null
    const originX=clip?+clip.x||0:0,originY=clip?+clip.y||0:0
    const iw=num(d.screenshotWidth??d.imageWidth??d.screenshot?.width)
    const ih=num(d.screenshotHeight??d.imageHeight??d.screenshot?.height)
    if(Number.isFinite(iw)&&iw>0){
      // 图片宽高推导:区域 CSS 宽 = clip 宽或视口宽;不依赖任何预估 scale
      const regionW=clip&&+clip.width>0?+clip.width:ctx.viewportWidth
      const regionH=clip&&+clip.height>0?+clip.height:ctx.viewportHeight
      if(!regionW)throw invalid('coordinateClick','screenshotWidth conversion needs viewport width from state',null)
      vx=originX+x*(regionW/iw)
      vy=originY+(Number.isFinite(ih)&&ih>0&&regionH?y*(regionH/ih):y*(regionW/iw))
      note=`screenshot px * (${regionW}/${iw}) + origin(${originX},${originY}) = viewport CSS px`
    }else{
      const scale=num(d.screenshotScale??d.scale??ctx.screenshotScale)
      if(!Number.isFinite(scale)||scale<=0)
        throw invalid('coordinateClick','screenshot coordinates need screenshotWidth/screenshotHeight from the screenshot result (preferred) or screenshotScale>0',null)
      vx=originX+x/scale;vy=originY+y/scale
      note=`screenshot px / ${scale} + origin(${originX},${originY}) = viewport CSS px`
    }
  }else if(space==='page'||space==='document'){
    vx=x-(ctx.scrollX||0);vy=y-(ctx.scrollY||0);note='page px - scroll = viewport CSS px'
  }else if(space==='normalized'||space==='ratio'){
    if(!ctx.viewportWidth||!ctx.viewportHeight)throw invalid('coordinateClick','normalized coordinates need viewport size from state',null)
    vx=x*ctx.viewportWidth;vy=y*ctx.viewportHeight;note='normalized * viewport = viewport CSS px'
  }else throw invalid('coordinateClick','unknown coordinateSpace: '+space,null)
  return {x:Math.round(vx*100)/100,y:Math.round(vy*100)/100,coordinateSystem:COORDINATE_SYSTEM,
    input:{x,y,coordinateSpace:space},conversion:note}
}
function viewportMeta(v={}){
  const width=v.width||v.innerWidth||0,height=v.height||v.innerHeight||0
  const dpr=v.devicePixelRatio||1,zoom=v.zoomFactor||1
  // 默认截图 maxWidth=1600 会缩放,state 的 screenshotScale 按默认截图预估,
  // 与 screenshot 返回的实际 scale 同义;rawScreenshotScale 为未缩放原始倍率。
  // devicePixelRatio 本身已含 zoom 因子(悬浮缩放 zoom=0.4 时 dpr≈0.4*显示器缩放),
  // 再乘 zoom 会重复计算、截图坐标换算错数倍;原始倍率就是 dpr。
  const rawScale=dpr
  const estScale=width&&width*rawScale>1600?Math.round((1600/width)*1000)/1000:rawScale
  return {coordinateSystem:COORDINATE_SYSTEM,
    viewport:{width,height,devicePixelRatio:dpr,zoomFactor:zoom,
      scrollX:v.scrollX||0,scrollY:v.scrollY||0,
      pageWidth:v.pageWidth||width,pageHeight:v.pageHeight||height},
    screenshotScale:estScale,rawScreenshotScale:rawScale,screenshotScaleIsEstimate:true,
    coordinateHelp:'所有坐标均为视口 CSS 像素(CDP 实测各 zoom 精确命中)。state 的 screenshotScale 只是默认截图预估,不含 maxBytes 缩放与降级裁剪,禁止用它换算已返回图片;截图后按 screenshot 结果的 coordinateMapping 点击:coordinateClick{coordinateSpace:"screenshot",screenshotWidth:image.width,screenshotHeight:image.height,screenshotClip:clip},或 normalized 比例'}
}
// 超时预算:操作级 < 中继级(默认60s) < 控制端;长操作可传 timeoutMs(上限55s)
function timeoutBudget(d={},action=''){
  // 操作级必须小于中继级:同时传 timeoutMs 与 timeoutSec 时取更严的一边,
  // 避免中继先超时、操作还在后台继续产生副作用。
  let ms=num(d.timeoutMs)
  const relayCap=Number.isFinite(num(d.timeoutSec))?num(d.timeoutSec)*1000-5000:NaN
  if(Number.isFinite(ms)&&Number.isFinite(relayCap))ms=Math.min(ms,relayCap)
  else if(!Number.isFinite(ms)&&Number.isFinite(relayCap))ms=relayCap
  // screenshot 专属预算更短:全屏截图偶发挂起时靠降级重试,不干等到中继 60s
  if(!Number.isFinite(ms))ms=['open','newTab','goto'].includes(action)?50000:(action==='screenshot'?30000:45000)
  return Math.max(1000,Math.min(55000,Math.round(ms)))
}
class TimeoutError extends Error{
  constructor(action,stage,elapsedMs,timeoutMs){
    super(`timeout after ${elapsedMs}ms at stage "${stage}" (budget ${timeoutMs}ms); retry with a larger timeoutMs or split the operation`)
    this.code='timeout';this.layer='automation';this.action=action;this.stage=stage
    this.elapsedMs=elapsedMs;this.timeoutMs=timeoutMs;this.retryable=true
  }
}
// ---- 提交/发送按钮推断(纯逻辑,页面侧注入同一份函数,避免两处口径漂移)----
// 抖音等评论发送键常是无文字图标按钮:靠 aria/title/type=submit/同容器位置推断,
// 推断依据随候选返回;分数接近仍由 pickCandidate 报 ambiguous,不误触。
const SUBMIT_WORDS=['发送','发布','发表','立即发布','确认发布','send','post','publish','submit','tweet']
function scoreSubmitCandidate(c={}){
  const text=normalizeText(c.text),aria=normalizeText(c.aria),title=normalizeText(c.title)
  const hint=normalizeText(c.hint)
  let score=0;const basis=[]
  // 强语义只认全等/白名单组合:「发送表情」「评论区」「发布视频」「posts」
  // 这类前缀后缀命中绝不能压过真发送键;「评论/comment」单独只是弱信号。
  const STRONG=/^(发送|发布|发表|立即发布|确认发布|确认发送|发送评论|发布评论|发表评论|发送回复|发布回复|send|post|publish|submit|tweet)$/
  const WEAK=/^(评论|回复|comment|reply)$/
  const NEG=/(表情|图片|附件|上传|提到|话题|取消|关闭|返回|删除|emoji|sticker|image|attach|upload|mention|cancel|close)/
  const hit=(v,pts,label)=>{
    if(!v)return
    if(STRONG.test(v)){score+=pts;basis.push(label+':'+v.slice(0,20))}
    else if(WEAK.test(v)){score+=15;basis.push(label+'-weak:'+v.slice(0,20))}}
  hit(text,70,'text');hit(aria,70,'aria');hit(title,60,'title')
  if(c.type==='submit'){score+=50;basis.push('type=submit')}
  if(c.inForm){score+=10;basis.push('in-form')}
  if(c.iconOnly){score+=25;basis.push('icon-only-button')}
  if(c.nearInput){score+=30;basis.push('near-input-container')}
  if(c.rightOfInput){score+=15;basis.push('right-of-input')}
  if(c.belowInput){score+=10;basis.push('below-input')}
  if(/(^|[\s_-])(send|submit|publish|post|comment)([\s_-]|$)/.test(hint)){score+=20;basis.push('class/id-hint')}
  // 负向语义(表情/图片/@等)强扣分:位置再像发送键也不许顶替
  for(const v of [text,aria,title])if(v&&NEG.test(v)&&!STRONG.test(v)){
    score-=90;basis.push('negative:'+v.slice(0,20));break}
  if(c.disabled){score-=40;basis.push('disabled')}
  return {score,basis,inferred:basis.join('+')||'none'}
}
// 发送确认判定:点击成功 != 发送成功。用点击前后快照信号判定,宁可 unconfirmed
// 也不假报成功;unconfirmed 时调用方必须先 state 核对,禁止盲目重试(防重复评论)。
function judgeSendConfirmation(before={},after={}){
  const signals=[]
  const bv=String(before.inputValue||''),av=String(after.inputValue||'')
  if(bv.trim()&&!av.trim())signals.push('input-cleared')
  else if(bv.trim()&&av.trim()&&av!==bv&&!av.includes(bv.trim()))signals.push('input-changed')
  if(before.buttonDisabled===false&&after.buttonDisabled===true)signals.push('button-back-to-disabled')
  if(before.buttonPresent!==false&&after.buttonPresent===false)signals.push('button-gone')
  const bt=before.toastTexts||[],at=after.toastTexts||[]
  const newToast=at.filter(t=>t&&!bt.includes(t))
  if(newToast.length)signals.push('toast:'+newToast[0].slice(0,40))
  if(Number.isFinite(before.textOccurrences)&&Number.isFinite(after.textOccurrences)
     &&after.textOccurrences>before.textOccurrences)signals.push('comment-text-appeared')
  return {confirmed:signals.length>0,signals,
    inputCleared:signals.includes('input-cleared'),
    ...(signals.length?{}:{warning:'send unconfirmed: do NOT retry blindly (duplicate comment risk); run state to verify first'})}
}
// 截图降级计划:全屏 capturePage 偶发挂起(视频/GPU 繁忙)时逐级缩小区域/降质重试,
// 每级有独立短超时,总时长显著小于中继 60s;显式 clip 时按比例缩小 clip。
function screenshotMaxBytes(d={}){
  // 回传体积预算:线上旧中继 /device/result body 上限只有 1MB(新版 16MB,
  // 需重启中继才生效)。默认把图片压到 700KB 内(base64 后约 933KB+元信息
  // 仍在 1MB 内),旧中继下全屏截图也能回传,不再干等 60s device timeout。
  // 中继已重启的环境可传 maxBytes 放宽(上限 3.5MB)。
  const n=Number(d.maxBytes)
  return Number.isFinite(n)&&n>0?Math.max(50000,Math.min(3500000,Math.round(n))):700000
}
function screenshotPlan(d={},vp={}){
  const vw=vp.width||1200,vh=vp.height||800
  const clip=d.clip&&typeof d.clip==='object'
    ?{x:+d.clip.x||0,y:+d.clip.y||0,width:+d.clip.width,height:+d.clip.height}:null
  const baseFormat=String(d.format||'png').toLowerCase()==='jpg'?'jpeg':String(d.format||'png').toLowerCase()
  const maxWidth=Number.isFinite(+d.maxWidth)?Math.max(320,Math.min(3840,+d.maxWidth)):1600
  const shrink=(c,fx,fy)=>c?{x:c.x,y:c.y,width:Math.max(64,Math.round(c.width*fx)),height:Math.max(64,Math.round(c.height*fy))}
    :{x:0,y:0,width:Math.max(64,Math.round(Math.min(vw,1280)*fx)),height:Math.max(64,Math.round(Math.min(vh,800)*fy))}
  const cap=Number.isFinite(num(d.captureTimeoutMs))
    ?Math.max(300,Math.min(20000,num(d.captureTimeoutMs))):null
  const t=ms=>cap?Math.min(ms,cap):ms
  return [
    {attempt:1,clip,format:baseFormat,maxWidth,timeoutMs:t(12000),degraded:false},
    {attempt:2,clip:shrink(clip,1,1),format:'jpeg',maxWidth:Math.min(maxWidth,1280),timeoutMs:t(8000),degraded:true,
     reason:'full capture timed out; retrying top-left region as jpeg'},
    {attempt:3,clip:shrink(clip,0.62,0.62),format:'jpeg',maxWidth:800,timeoutMs:t(6000),degraded:true,
     reason:'region capture timed out; retrying smaller region'}]
}
// ---- 目标显露规划(纯逻辑,页面侧注入同一份):元素中心被粘性头/浮层遮挡或
// 在视口外时,算出要给可滚祖先/窗口施加的滚动增量,把中心移到无遮挡处。
// 约定:scrollDeltaY>0 表示向下滚(scrollTop 增大),元素在视口中上移;
// newCenter = center - scrollDelta。avoidDirections 供上次滚不动(到边界)时换边。
function planReveal(input){
  const r=(input&&input.rect)||{},vp=(input&&input.viewport)||{}
  const occ=input&&input.occluderRect
  const margin=(input&&input.margin)!=null?input.margin:12
  const vw=vp.width||0,vh=vp.height||0
  const cx=(r.x||0)+(r.width||0)/2,cy=(r.y||0)+(r.height||0)/2
  const clamp=(v,lo,hi)=>hi<lo?(lo+hi)/2:Math.max(lo,Math.min(hi,v))
  let dx=clamp(cx,margin,Math.max(margin,vw-margin))
  let dy=clamp(cy,margin,Math.max(margin,vh-margin))
  const covers=(px,py)=>!!(occ&&px>=occ.x&&px<=occ.x+occ.width&&py>=occ.y&&py<=occ.y+occ.height)
  let direction=null
  if(covers(dx,dy)){
    // 四个逃逸点:中心移到遮挡物四边外 margin 处,取移动最小且仍在视口内者;
    // 粘性顶栏通常选 below(元素下移=向上滚),底栏选 above。
    const avoid=(input&&input.avoidDirections)||[]
    const options=[
      {direction:'below',x:dx,y:occ.y+occ.height+margin},
      {direction:'above',x:dx,y:occ.y-margin},
      {direction:'right',x:occ.x+occ.width+margin,y:dy},
      {direction:'left',x:occ.x-margin,y:dy}]
      .filter(o=>!avoid.includes(o.direction)
        &&o.x>=margin&&o.x<=vw-margin&&o.y>=margin&&o.y<=vh-margin
        &&!covers(o.x,o.y))
      .sort((a,b)=>(Math.abs(a.x-cx)+Math.abs(a.y-cy))-(Math.abs(b.x-cx)+Math.abs(b.y-cy)))
    if(options.length){dx=options[0].x;dy=options[0].y;direction=options[0].direction}
    else return {scrollDeltaX:0,scrollDeltaY:0,desiredCenter:{x:dx,y:dy},
      direction:null,blocked:true,
      reason:'occluder covers every reachable center position in viewport'}
  }
  return {scrollDeltaX:Math.round(cx-dx),scrollDeltaY:Math.round(cy-dy),
    desiredCenter:{x:Math.round(dx),y:Math.round(dy)},direction,blocked:false}
}
// ---- 白屏判定(纯逻辑,页面侧注入同一份):加载完成但 DOM 近空 = 白屏。
// 探针字段缺失/仍在 loading/有交互元素或媒体时绝不判白屏,防误重载正常页
// (登录页、视频画布页、极简页)。textLength 为限量扫描的可见文本长度。
function judgeBlankPage(probe){
  if(!probe||typeof probe!=='object'||probe.readyState==null
     ||probe.textLength==null||probe.elementCount==null)
    return {blank:false,unknown:true,reason:'content probe incomplete'}
  if(probe.readyState==='loading')
    return {blank:false,unknown:false,reason:'still loading'}
  const text=+probe.textLength||0,els=+probe.elementCount||0
  const interactive=+probe.interactiveCount||0,media=+probe.mediaCount||0
  if(interactive>0||media>0)
    return {blank:false,unknown:false,reason:'interactive/media elements present'}
  if(text<=2&&els<=12)
    return {blank:true,unknown:false,
      reason:'readyState='+probe.readyState+' but near-empty DOM (text='+text+', elements='+els+')'}
  if(text===0&&els<=40)
    return {blank:true,unknown:false,
      reason:'readyState='+probe.readyState+' but no visible text (elements='+els+')'}
  return {blank:false,unknown:false,reason:'content present'}
}
// ---- 可滚容器判定/排序(纯逻辑,页面侧注入同一份)----
// overflow visible 的元素内容溢出也不滚;hidden 可编程滚动(auto/scroll/overlay 同)。
function isScrollableMetrics(m){
  if(!m)return false
  const oy=String(m.overflowY||''),ox=String(m.overflowX||'')
  const canY=(+m.scrollHeight||0)>(+m.clientHeight||0)+4
    &&['auto','scroll','overlay','hidden'].includes(oy)
  const canX=(+m.scrollWidth||0)>(+m.clientWidth||0)+4
    &&['auto','scroll','overlay','hidden'].includes(ox)
  return canY||canX
}
// state 暴露内层可滚容器:只留真可滚、按可见面积降序、限量,描述符原样透传。
function rankScrollableContainers(list,limit){
  const cap=limit==null?8:Math.max(0,Math.min(20,limit))
  return (list||[]).filter(c=>c&&isScrollableMetrics(c)
      &&c.rect&&c.rect.width>0&&c.rect.height>0)
    .sort((a,b)=>(b.rect.width*b.rect.height)-(a.rect.width*a.rect.height))
    .slice(0,cap)
}
function helpDoc(){
  return {ok:true,action:'help',coordinateSystem:COORDINATE_SYSTEM,
    coordinateHelp:'唯一主坐标系:视口 CSS 像素。state 返回 viewport/devicePixelRatio/screenshotScale;coordinateClick 可用 coordinateSpace=screenshot|page|normalized 显式换算。',
    muted:'Agent 新建浏览器窗口/标签(及页面弹窗新标签)时默认静音;创建之后是否静音完全由用户在菜单手动决定,Agent 的后续操作/会话起止/模式切换/复用已有标签绝不改变音量。操作返回与 state/tabs 的 muted 为当前标签实际状态。',
    timeout:'操作级默认 45s(open/newTab/goto 50s),可传 timeoutMs(≤55s);中继默认 60s(timeoutSec),两者同传时操作预算自动压到中继之下;超时错误含 layer/stage/elapsedMs/retryable。',
    actions:{
      open:'{member,action:"open",url,newWindow?,activate?(默认true),present?:"background|inactive|foreground",mode?,waitContent?(默认true),waitContentMs?(内容等待预算,默认9000),reloadOnBlank?(默认true)} 打开/复用 AI 窗口新标签;默认不抢焦点、不取消用户最小化,present:"foreground" 才拉到前台。带 url 时等加载完成+内容非空才报 ok(结果 content{blank,waitedMs,reloaded});白屏(readyState 完成但 DOM 近空)自动重载一次,仍白屏报 code:"blank_page" retryable:true 并给 hint(可经站点首页入口再进,如创作中心白屏先开首页点发布入口),不假报成功',
      newTab:'同 open;新标签默认激活并返回 tabId/active;标签数达 maxTabs(默认30)报错不堆积,传 reuse:true 复用最旧非活动标签',
      goto:'{action:"goto",url,tabId?,waitContent?,reloadOnBlank?} 同 open 的内容等待/白屏重载一次/blank_page 结构化报错',tabs:'列出该成员 AI 标签',
      activateTab:'{action:"activateTab",tabId} 只切 AI 窗口内标签,不抢窗口焦点',
      closeTab:'{action:"closeTab",tabId?}',
      click:'{action:"click",text|selector,exact?,preview?/dryRun?,index?,allowAmbiguous?,role?,frameUrl?|frameIndex?} frameUrl/frameIndex 在子 frame(iframe)内定位并自动换算坐标,如 Cloudflare 复选框 click{text:"请验证您是真人",frameUrl:"challenges.cloudflare.com"} exact 只认全等;preview 只返回命中与候选不点击;多候选接近时报 ambiguous_match。评论发送键(无文字图标按钮):{action:"click",intent:"submit",nearText?:"<输入框占位/文字>",nearSelector?,allowSend:true,confirmSend?:true} 在输入框同容器内推断提交按钮(候选带 inferred 依据,歧义仍报 ambiguous);发送/发布默认拦截,明确授权才传 allowSend:true;返回 sendConfirmation{confirmed,signals},unconfirmed 时禁止盲目重试、先 state 核对防重复评论。locate/state/click/fill/type 穿透 open shadow DOM(含嵌套);closed shadow 够不到时报错提示用 coordinateClick 兜底。点击激活型懒挂载评论框(未点击只是占位 div):click text 可命中占位区并激活挂载编辑器(返回 activatable/activated/editorMounted);intent submit 的 nearText/nearSelector 未激活时报 code=input_not_activated、不匹配报 anchor_not_found,绝不静默回退搜索框等其他输入框,先 type/click 占位区激活再重试;非法 selector 报 code=invalid_selector(含 layer/stage),不吞成 not_found',
      coordinateClick:'{action:"coordinateClick",x,y,coordinateSpace?:"viewport|screenshot|page|normalized",screenshotWidth?,screenshotHeight?,screenshotClip?,screenshotScale?} 截图上读到的像素坐标必须传 coordinateSpace:"screenshot"+screenshotWidth/Height(screenshot 结果 image 实际宽高,降级裁剪再加 screenshotClip:clip),系统自动换算到视口 CSS 像素;或传 normalized 比例。禁止拿图片像素当 CSS 像素直点,也禁止用 state 预估 screenshotScale 换算',
      fill:'{action:"fill",text|selector,value,preview?,mode?:"paste"} 清空后真实输入;preview 只返回命中不输入;返回最终 value/placeholder/typed。text 可为点击激活型占位文字(如评论框占位):自动先点击占位区激活、等编辑器挂载再输入校验(返回 activated/activation),preview 只返回将激活的占位区(willActivate)不真点不真输入;编辑器未挂载报 editor_not_mounted',
      type:'{action:"type",text|selector,value,preview?,mode?:"paste"} 在末尾追加真实输入;占位文本不算内容,不会误删首字;preview 只返回命中不输入。占位覆盖层/兄弟/aria 已关联到编辑器 placeholder,激活后仍可按占位文字定位;tabindex=-1 的语义编辑元素不丢弃,零高但有可见占位/容器的编辑器仍算可见',
      keyboard:'{action:"keyboard",key|keys:["Control+A"]}',
      scroll:SCROLL_EXPECTED,
      state:'结构化状态+纯文本兜底;frames 列出全部子 frame{index,url,name,rect(主视口CSS),crossOrigin}——Cloudflare 验证等 iframe 内容主文档定位不到时,先看 frames,再 click/type/state 传 frameUrl:<url子串> 或 frameIndex 在该 frame 内定位(坐标自动加 iframe 偏移换算到主视口);frame 内仍找不到报 frame_not_found/frame_ambiguous 并带 frames 列表,兜底用 coordinateClick 点 iframe 区域。(degraded:true 表示降级);含 viewport 与坐标换算。inputs 含点击激活型占位区(activatable:true/activation:"click"/placeholder/rect),可直接用其 placeholder 文字 type/click 激活。scrollableContainers(≤8,按可见面积降序)暴露内层可滚容器{descriptor,selector,rect,scrollTop/Left,scrollHeight/Width,clientHeight/Width,canScrollUp/Down}:整页不滚时先看它,再 scroll{selector:<其selector>,deltaY} 或 scroll{container:"largest"};content/blankPage 标明是否白屏。click/fill/type 定位后自动穿越全部可滚祖先把目标滚到中心并复检遮挡:被粘性头/浮层盖住时自动调整滚动偏移绕开(有界重试),仍遮挡报 code:"occluded" 并带 occluder{tag,descriptor,rect}/reveal 尝试记录,不要盲重试同一动作——先 scroll{targetSelector:<目标>,to:"top"} 或关浮层再试',
      screenshot:'结果带 coordinateMapping{imageWidth,imageHeight,originCss,cssPerImagePxX/Y,howToClick} 与 image.width/height:按图上像素点击时把 howToClick 的参数原样用于 coordinateClick,不要自己估 scale。{action:"screenshot",format?:"png|jpeg",quality?,maxWidth?,clip?:{x,y,width,height},includeImage?(默认true),maxBytes?(默认700000,旧中继1MB回传上限内;中继已重启可放宽)} 直接返回 image.dataUrl(超体积预算自动转 JPEG/降质/缩放并在 convertedFrom 说明),同时保留 file/path。默认预算 30s;全屏 capture 挂起时自动降级为区域 JPEG 重试(返回 degraded/attempts/captureMs),不干等中继 60s',
      upload:'{action:"upload",files:[白名单内路径],selector?}',
      setMode:'{action:"setMode",mode:"front|float"} 悬浮窗外框固定16:9、页面按1024宽排版缩小(state视口宽≈1024,zoomFactor≈0.5,截图为小窗物理像素);用户最小化或Agent操作进行中延后应用,不拉起窗口',
      sessionStart:'开始 AI 会话(不改变音量)',sessionEnd:'结束 AI 会话(不改变音量)',
      stopBeforePublish:'停在发布前并返回 state',publish:'默认拦截,不自动发布'}}
}
module.exports={COORDINATE_SYSTEM,ACTIONS,SCROLL_EXPECTED,invalid,parseScroll,normalizeText,
 scoreCandidate,pickCandidate,cleanEditableValue,toViewportPoint,viewportMeta,timeoutBudget,TimeoutError,helpDoc,
 scoreSubmitCandidate,judgeSendConfirmation,screenshotPlan,screenshotMaxBytes,SUBMIT_WORDS,screenshotMapping,pickFrame,
 planReveal,judgeBlankPage,isScrollableMetrics,rankScrollableContainers}
