'use strict'
// 窗口所有权/呈现策略(纯逻辑,可单测):
// 用户意图(minimized/visible/focused)与 Agent 意图(background/present)分离。
// Agent 后台操作永远不改变窗口呈现;只有显式 present 才允许拉到前台;
// 用户手动操作永远优先。任务栏:所有顶层业务窗口 skipTaskbar 恒为 false,
// 最小化是系统状态而不是 hide(),图标由同一 AppUserModelID 分组。
const APP_USER_MODEL_ID='com.muse.collaboration-workbench'
function decidePresent(state={},intent={}){
  const minimized=!!state.minimized,visible=state.visible!==false
  const who=intent.who||'agent' // user | agent
  const want=intent.present||'background' // background | inactive | foreground
  if(who==='user')return {action:'foreground',restore:minimized,show:true,focus:true,moveTop:true,reason:'user-intent'}
  if(want==='foreground')return {action:'foreground',restore:minimized,show:true,focus:true,moveTop:true,briefTop:true,reason:'agent-explicit-present'}
  if(minimized)return {action:'none',restore:false,show:false,focus:false,moveTop:false,reason:'user-minimized'}
  if(!visible&&intent.isNew)return {action:'inactive',restore:false,show:true,focus:false,moveTop:false,reason:'agent-new-window'}
  if(!visible)return {action:'none',restore:false,show:false,focus:false,moveTop:false,reason:'user-hidden'}
  return {action:'none',restore:false,show:false,focus:false,moveTop:false,reason:'already-visible'}
}
// Agent 改窗口模式(float/front)时,用户最小化状态不能被模式切换吞掉:
// 最小化期间延后切换,等用户从任务栏恢复后再应用。Agent 操作进行中
// (operating>0)切换模式会让视口在 locate 与 click 之间跳变,同样延后到
// 操作结束再应用;用户手动切换永远优先、立即应用。
function decideModeChange(state={},intent={}){
  if(intent.manual)return {apply:true,defer:false,reason:'user-intent'}
  if(state.minimized)return {apply:false,defer:true,reason:'user-minimized'}
  if(state.operating>0)return {apply:false,defer:true,reason:'agent-operating'}
  return {apply:true,defer:false,reason:'agent-background'}
}
// 悬浮小窗:窗口外框固定 16:9,宽高始终等比,不允许单独调宽/高;
// 页面按基准宽 1024 排版再等比缩小显示(zoom=网页内容宽/1024),
// 避免小视口响应式布局把桌面站元素挤出画面。悬浮模式没有接管入口,
// 要操作页面先恢复正常窗口;切回前台恢复每标签原 zoom。
const FLOAT_ASPECT=16/9
const FLOAT_BASE_WIDTH=1024
const FLOAT_DEFAULT_WIDTH=520
const FLOAT_MIN_WIDTH=400 // 顶部条(恢复窗口+静音+最小化)在 400 宽不重叠
const FLOAT_MIN_HEIGHT=Math.round(FLOAT_MIN_WIDTH/FLOAT_ASPECT) // 225
const FLOAT_CORNERS=['top-left','top-right','bottom-left','bottom-right']
const FLOAT_MARGIN=24
function normalizeFloatBounds(bounds={},workArea=null,corner='bottom-left'){
  // 以记忆宽度为准归一化为 16:9(旧 520x380 -> 520x293);位置钳回工作区内
  // (workArea 已避开任务栏)。无记忆位置时按默认角落定位(默认左下角,
  // 留 24px);已有记忆位置(用户手动拖过)原样保留,角落设置只在新建
  // 悬浮窗/无记忆时生效,绝不反复覆盖用户拖动。高度超工作区时反推宽度。
  let width=Math.round(Number(bounds.width)||FLOAT_DEFAULT_WIDTH)
  width=Math.max(FLOAT_MIN_WIDTH,width)
  if(workArea&&workArea.width>0)width=Math.min(width,Math.max(FLOAT_MIN_WIDTH,workArea.width))
  let height=Math.round(width/FLOAT_ASPECT)
  if(workArea&&workArea.height>0&&height>workArea.height){
    height=Math.max(FLOAT_MIN_HEIGHT,workArea.height)
    width=Math.round(height*FLOAT_ASPECT)
  }
  let x=Number.isFinite(bounds.x)?Math.round(bounds.x):null
  let y=Number.isFinite(bounds.y)?Math.round(bounds.y):null
  if(workArea){
    const c=FLOAT_CORNERS.includes(corner)?corner:'bottom-left'
    if(x===null)x=c.endsWith('left')
      ?workArea.x+FLOAT_MARGIN
      :workArea.x+workArea.width-width-FLOAT_MARGIN
    if(y===null)y=c.startsWith('top')
      ?workArea.y+FLOAT_MARGIN
      :workArea.y+workArea.height-height-FLOAT_MARGIN
    x=Math.max(workArea.x,Math.min(x,workArea.x+Math.max(0,workArea.width-width)))
    y=Math.max(workArea.y,Math.min(y,workArea.y+Math.max(0,workArea.height-height)))
  }
  return {x,y,width,height}
}
function floatZoom(contentWidth,baseWidth=FLOAT_BASE_WIDTH){
  // 网页内容宽(物理 DIP)/基准宽;内容宽未知时按默认窗宽估算,钳在合理区
  const w=Number(contentWidth)>0?Number(contentWidth):FLOAT_DEFAULT_WIDTH
  const base=Number(baseWidth)>0?Number(baseWidth):FLOAT_BASE_WIDTH
  return Math.min(1,Math.max(0.2,w/base))
}
function enterFloatZoomState(state={},currentZoom,contentWidth){
  // 进悬浮:保存前台 zoom(只存第一次,悬浮内重复应用不覆盖),目标为悬浮 zoom
  const saved=Number.isFinite(state.frontZoom)?state.frontZoom
    :(Number.isFinite(currentZoom)&&currentZoom>0?currentZoom:1)
  return {frontZoom:saved,zoom:floatZoom(contentWidth)}
}
function exitFloatZoomState(state={}){
  // 切回前台/分离:恢复进悬浮前的前台 zoom,悬浮期间的缩放不带回前台。
  // frontZoom 是每标签持久的前台偏好,不在退出时清掉:清掉后下一次进悬浮
  // 会把"当前 zoom"重新存为前台记忆,一旦当前 zoom 已被 Chromium 的
  // origin 记忆污染(导航完成/同站其他窗口写入悬浮小缩放),错误值就被
  // 固化、多次进出悬浮后缩放漂移。保留它使任何路径都能幂等重申。
  const saved=Number.isFinite(state.frontZoom)&&state.frontZoom>0?state.frontZoom:1
  return {frontZoom:saved,zoom:saved}
}
function initialFrontZoom(mode){
  // 悬浮中新建的标签没有前台历史:前台偏好定为 100%,绝不能把创建那一刻
  // webContents 的当前 zoom(可能是 origin 记忆里的悬浮小缩放)存为前台记忆,
  // 否则恢复正常窗口后页面停在小缩放。前台新建则等进悬浮/用户调缩放时再定。
  return mode==='float'?1:null
}
function zoomTarget(state={},mode,contentWidth,currentZoom){
  // zoom 单一事实源:目标 zoom 只由当前模式 + 每标签 frontZoom 决定,
  // 导航/切标签/resize/restore/模式切换/新建/分离/关闭标签后都按此幂等
  // 重申,Chromium 按 origin+session 的 zoom 记忆串扰因此被覆盖回正。
  if(mode==='float'){
    const st=enterFloatZoomState(state,currentZoom,contentWidth)
    return {frontZoom:st.frontZoom,zoom:st.zoom}
  }
  return exitFloatZoomState(state)
}
function decideRelayout(state={}){
  // restore/show 后统一 relayout 的判定:最小化中不布局(尺寸是假的,
  // 写 bounds 会把视图压成 0/错位,恢复后只剩透明框);尺寸未定型
  // (restore 事件到达时 contentSize 可能仍是最小化尺寸)则短重试等定型,
  // 而不是把 0 尺寸写进视图后靠用户拖拽 resize 才恢复。
  if(state.minimized)return {apply:false,retry:false,reason:'minimized'}
  const w=Number(state.width)||0,h=Number(state.height)||0
  const minW=state.mode==='float'?200:320,minH=state.mode==='float'?100:200
  if(w<minW||h<minH)return {apply:false,retry:true,reason:'size-not-settled'}
  return {apply:true,retry:false,reason:'settled'}
}
function browserWindowOptions(owner){
  // AI 窗口与用户窗口同等:可聚焦、可最小化/最大化、任务栏有图标。
  // 不再用 focusable:false 做焦点隔离——那会让窗口从任务栏/Alt+Tab 消失,
  // 且与最小化状态互相打架。焦点隔离靠"不主动激活 + CDP 输入"实现。
  return {show:false,skipTaskbar:false,focusable:true,minimizable:true,maximizable:true}
}
function floatWindowOptions(){
  return {show:false,frame:false,transparent:true,alwaysOnTop:true,skipTaskbar:false,
    focusable:true,minimizable:true,maximizable:false,resizable:true}
}
// 静音:创建默认 + 用户主权(标签级纯逻辑)。
// 唯一自动静音触发点是"新建"这一刻:Agent 新建窗口/标签、页面弹窗新标签
// 在导航/加载前默认静音,避免打开瞬间出声;悬浮模式中新建的标签同样默认
// 静音(既有悬浮默认)。创建之后是否静音完全由用户手动开关决定:Agent 的
// 普通操作、会话起止、模式切换、接管/恢复、复用已有窗口/标签都绝不改
// 音量——用户手动开启的声音代表用户想同时听,Agent 不得打断。
function initialMuteState({origin='user',mode}={}){
  // origin: agent | popup | user。用户自己新建的标签(前台)默认有声。
  return {muted:origin!=='user'||mode==='float',userDecided:false,origin}
}
function userToggleMuteState(state={}){
  // 创建后唯一改变静音状态的入口:用户菜单手动开关,作用于当前标签。
  return {...state,muted:!state.muted,userDecided:true}
}
function preserveMuteState(state={}){
  // Agent 操作/会话/模式切换/接管/复用已有标签:原样保留用户决定。
  return {...state}
}
function inheritMuteState(state={}){
  // 分离为独立窗口:继承该标签当前状态(含用户手动决定),不重置为默认。
  return {...state}
}
module.exports={APP_USER_MODEL_ID,decidePresent,decideModeChange,browserWindowOptions,floatWindowOptions,
  initialMuteState,userToggleMuteState,preserveMuteState,inheritMuteState,
  FLOAT_ASPECT,FLOAT_BASE_WIDTH,FLOAT_DEFAULT_WIDTH,FLOAT_MIN_WIDTH,FLOAT_MIN_HEIGHT,
  FLOAT_CORNERS,FLOAT_MARGIN,normalizeFloatBounds,floatZoom,enterFloatZoomState,exitFloatZoomState,
  initialFrontZoom,zoomTarget,decideRelayout}
