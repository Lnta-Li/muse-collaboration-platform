'use strict'
// 通用设置与全局文件白名单的纯逻辑(无 Electron 依赖,可单测)。
// 持久化仍走 workbench 的 ui-state.json;这里只做校验/归一/迁移合并,
// 保证默认值只在首次创建时生效,用户手动选择不被覆盖。
const THEMES=['light','dark','system']
const CLOSE_ACTIONS=['tray','quit']
// 悬浮小窗默认角落:左上/右上/左下/右下,默认左下角(Leo 2026-12-29)。
const FLOAT_CORNERS=['top-left','top-right','bottom-left','bottom-right']
// 程序图标:黑色 Muse(默认,旧行为)/白色 Muse/自定义图片。
const APP_ICONS=['black','white','custom']
// 默认值保持旧行为:外观跟随系统(旧版即如此)、关闭按钮直接退出(旧版即如此)、开机不自启、非静默启动、
// 成员后台节流默认开启(旧版后台成员页即被节流;关闭才保活,见 member-views.cjs 统一管理器)。
const GENERAL_DEFAULTS=Object.freeze({theme:'system',closeAction:'quit',autoLaunch:false,silentStart:false,floatCorner:'bottom-left',appIcon:'black',memberThrottle:true})
// 静默启动:仅开机自启动的登录项带此参数;手动打开(无参数)永远正常显示窗口,
// 即使静默启动开关开着。参数与开关同时成立才隐藏窗口,开关关掉后残留参数也不生效。
const SILENT_ARG='--silent'
function loginItemArgs(baseArgs,silentStart){
  const base=Array.isArray(baseArgs)?baseArgs.filter(a=>a!==SILENT_ARG):[]
  return silentStart?[...base,SILENT_ARG]:base
}
function shouldStartHidden(argv,settings){
  return Array.isArray(argv)&&argv.includes(SILENT_ARG)&&!!(settings&&settings.silentStart)
}
function normalizeGeneral(input){
  const s=input&&typeof input==='object'&&!Array.isArray(input)?input:{}
  return {
    theme:THEMES.includes(s.theme)?s.theme:GENERAL_DEFAULTS.theme,
    closeAction:CLOSE_ACTIONS.includes(s.closeAction)?s.closeAction:GENERAL_DEFAULTS.closeAction,
    autoLaunch:typeof s.autoLaunch==='boolean'?s.autoLaunch:GENERAL_DEFAULTS.autoLaunch,
    silentStart:typeof s.silentStart==='boolean'?s.silentStart:GENERAL_DEFAULTS.silentStart,
    floatCorner:FLOAT_CORNERS.includes(s.floatCorner)?s.floatCorner:GENERAL_DEFAULTS.floatCorner,
    appIcon:APP_ICONS.includes(s.appIcon)?s.appIcon:GENERAL_DEFAULTS.appIcon,
    memberThrottle:typeof s.memberThrottle==='boolean'?s.memberThrottle:GENERAL_DEFAULTS.memberThrottle
  }
}
function setGeneral(current,key,value){
  const next=normalizeGeneral(current)
  if(key==='theme'&&THEMES.includes(value))next.theme=value
  else if(key==='closeAction'&&CLOSE_ACTIONS.includes(value))next.closeAction=value
  else if(key==='autoLaunch'&&typeof value==='boolean')next.autoLaunch=value
  else if(key==='silentStart'&&typeof value==='boolean')next.silentStart=value
  else if(key==='floatCorner'&&FLOAT_CORNERS.includes(value))next.floatCorner=value
  else if(key==='appIcon'&&APP_ICONS.includes(value))next.appIcon=value
  else if(key==='memberThrottle'&&typeof value==='boolean')next.memberThrottle=value
  else throw Error('Invalid general setting')
  return next
}
// 全局白名单:去空白、按 Windows 路径大小写不敏感去重(保留首次出现写法)、限长。
function cleanWhitelist(list){
  if(!Array.isArray(list))return []
  const seen=new Set(),out=[]
  for(const item of list){
    if(typeof item!=='string')continue
    const dir=item.trim()
    if(!dir||dir.length>1024)continue
    const key=dir.replace(/[\\/]+$/,'').toLowerCase()
    if(seen.has(key))continue
    seen.add(key);out.push(dir)
    if(out.length>=200)break
  }
  return out
}
// 旧版每成员白名单迁移:全部成员条目并集+去重。
function unionWhitelist(lists){
  return cleanWhitelist((Array.isArray(lists)?lists:[]).flatMap(l=>Array.isArray(l)?l:[]))
}
// 右键菜单窗口高度:必须与 menu.html 的盒模型逐项对齐,否则内容溢出出滚动条。
// body 上下 margin 12+26=38,main 上下 padding 6+6=12、上下 border 1+1=2,
// 每项按钮 35,分隔线 hr 1+上下 margin 5+5=11。合计 chrome=52。
const MENU_CHROME=38+12+2
function menuWindowHeight(items){
  return MENU_CHROME+(Array.isArray(items)?items:[]).reduce((n,i)=>n+(i&&i.type==='separator'?11:35),0)
}
module.exports={THEMES,CLOSE_ACTIONS,FLOAT_CORNERS,APP_ICONS,GENERAL_DEFAULTS,SILENT_ARG,loginItemArgs,shouldStartHidden,normalizeGeneral,setGeneral,cleanWhitelist,unionWhitelist,MENU_CHROME,menuWindowHeight}
