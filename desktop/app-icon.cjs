'use strict'
// 程序图标选择:纯逻辑(无 Electron 依赖,可单测)。
// 图标分三处生效,机制不同:
// 1) 运行中窗口/任务栏按钮/托盘:主进程 setIcon/setImage 立即换;
// 2) 桌面/开始菜单/任务栏固定快捷方式:把 .lnk 的 IconLocation 指向
//    userData 里生成的多尺寸 .ico,再通知 Shell 刷新图标缓存;
// 3) exe 文件自身的内嵌图标运行时改不了,靠快捷方式指向 .ico 覆盖显示。
const fs=require('node:fs'),path=require('node:path')
const ICO_SIZES=[16,24,32,48,64,128,256]
// 组装 .ico:每尺寸一张 PNG(Vista+ 支持 PNG 压缩条目)。
function buildIco(entries){
  const list=(entries||[]).filter(e=>e&&e.png&&e.png.length)
    .sort((a,b)=>a.size-b.size)
  if(!list.length)throw Error('buildIco: no entries')
  const head=Buffer.alloc(6+16*list.length)
  head.writeUInt16LE(0,0);head.writeUInt16LE(1,2);head.writeUInt16LE(list.length,4)
  let offset=head.length
  list.forEach((e,i)=>{
    const o=6+16*i,size=e.size>=256?0:e.size
    head.writeUInt8(size,o);head.writeUInt8(size,o+1)
    head.writeUInt8(0,o+2);head.writeUInt8(0,o+3)
    head.writeUInt16LE(1,o+4);head.writeUInt16LE(32,o+6)
    head.writeUInt32LE(e.png.length,o+8);head.writeUInt32LE(offset,o+12)
    offset+=e.png.length
  })
  return Buffer.concat([head,...list.map(e=>e.png)])
}
// 自定义图片居中裁成正方形。
function centerCropRect(w,h){
  const side=Math.min(w,h)
  return {x:Math.floor((w-side)/2),y:Math.floor((h-side)/2),width:side,height:side}
}
// 给 BGRA 位图加圆角矩形 alpha 遮罩(边缘 1px 抗锯齿)。
// nativeImage.toBitmap() 是 BGRA;只改 alpha 通道,颜色不动。
function roundedAlpha(bitmap,w,h,radiusRatio=0.22){
  const r=Math.min(w,h)*radiusRatio
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    if(!(x<r||x>=w-r)||!(y<r||y>=h-r))continue
    const cx=x<r?r:w-1-r,cy=y<r?r:h-1-r
    const d=Math.hypot(x-cx,y-cy)
    const cover=Math.max(0,Math.min(1,r-d+0.5))
    const i=(y*w+x)*4+3
    bitmap[i]=Math.round(bitmap[i]*cover)
  }
  return bitmap
}
// 快捷方式归属判定:目标是本程序 exe,或文件名带程序名(源码测试程序
// 的桌面快捷方式目标是启动脚本,靠名字认)。只改已存在的,不新建。
function isAppShortcut(fileName,target,execPath){
  const base=path.win32.basename(String(target||'')).toLowerCase()
  if(base==='多ai协作平台.exe')return true
  if(execPath&&String(target||'').toLowerCase()===String(execPath).toLowerCase())return true
  return /多AI协作平台/.test(String(fileName||''))
}
// 要扫的快捷方式目录:桌面(用户+公共)、开始菜单(用户+公共)、任务栏固定。
// LAB_ICON_SHORTCUT_DIRS 覆盖(隔离测试只碰临时目录)。
function shortcutDirs(env=process.env){
  if(env.LAB_ICON_SHORTCUT_DIRS)
    return env.LAB_ICON_SHORTCUT_DIRS.split(';').map(s=>s.trim()).filter(Boolean)
  const dirs=[]
  const home=env.USERPROFILE||''
  const appData=env.APPDATA||(home?path.win32.join(home,'AppData','Roaming'):'')
  const programData=env.ProgramData||'C:\\ProgramData'
  const publicDir=env.PUBLIC||'C:\\Users\\Public'
  if(home)dirs.push(path.win32.join(home,'Desktop'),
    path.win32.join(home,'OneDrive','Desktop'))
  dirs.push(path.win32.join(publicDir,'Desktop'))
  if(appData)dirs.push(
    path.win32.join(appData,'Microsoft','Windows','Start Menu','Programs'),
    path.win32.join(appData,'Microsoft','Internet Explorer','Quick Launch','User Pinned','TaskBar'))
  dirs.push(path.win32.join(programData,'Microsoft','Windows','Start Menu','Programs'))
  return dirs
}
// 递归收集目录下 .lnk(限深,跳过无权限目录)。
function listShortcuts(dirs,depth=4){
  const out=[]
  const walk=(dir,d)=>{
    let items
    try{items=fs.readdirSync(dir,{withFileTypes:true})}catch{return}
    for(const it of items){
      const p=path.join(dir,it.name)
      if(it.isDirectory()){if(d<depth)walk(p,d+1)}
      else if(/\.lnk$/i.test(it.name))out.push(p)
    }
  }
  for(const dir of dirs||[])walk(dir,0)
  const seen=new Set()
  return out.filter(p=>{const k=p.toLowerCase()
    if(seen.has(k))return false;seen.add(k);return true})
}
module.exports={ICO_SIZES,buildIco,centerCropRect,roundedAlpha,
  isAppShortcut,shortcutDirs,listShortcuts}
