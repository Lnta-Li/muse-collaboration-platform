'use strict'
// 检查更新:GitHub Releases 核对 + 下载覆盖更新(纯逻辑可单测,IO 注入)。
// 仓库 Lnta-Li/muse-collaboration-platform;当前发行版资产为 win64 zip,
// 内含 多AI协作平台.exe + resources/app。用户数据在 %LOCALAPPDATA% 不动。
const REPO='Lnta-Li/muse-collaboration-platform'
const RELEASES_URL='https://api.github.com/repos/'+REPO+'/releases?per_page=10'
// 非 API 通道(不受未认证 API 60次/小时/IP 限流):latest 重定向定最新稳定版,
// atom feed 兜底,expanded_assets 页面取资产链接与 sha256。
const LATEST_URL='https://github.com/'+REPO+'/releases/latest'
const ATOM_URL='https://github.com/'+REPO+'/releases.atom'
const expandedAssetsUrl=tag=>'https://github.com/'+REPO+'/releases/expanded_assets/'
  +encodeURIComponent(tag)
const apiReleaseByTagUrl=tag=>'https://api.github.com/repos/'+REPO
  +'/releases/tags/'+encodeURIComponent(tag)
const userAgent=version=>'muse-collaboration-platform/'+String(version||'').replace(/^v/i,'')
  +' (+https://github.com/'+REPO+')'
// latest 的 302 Location -> tag;无发行版时 GitHub 跳到 /releases 列表页
function parseLatestTag(location){
  const m=String(location||'').match(/\/releases\/tag\/([^/?#]+)/)
  return m?decodeURIComponent(m[1]):null
}
// atom feed -> tag 列表(文档顺序,新到旧)
function parseAtomTags(xml){
  const tags=[],seen=new Set()
  for(const m of String(xml||'').matchAll(/\/releases\/tag\/([^"/<]+)/g)){
    const tag=decodeURIComponent(m[1])
    if(!seen.has(tag)){seen.add(tag);tags.push(tag)}
  }
  return tags
}
// expanded_assets HTML -> 资产列表(只认 releases/download,排除 Source code 归档);
// 页面给 sha256 摘要与近似大小,精确字节数未知故 size=0,靠 digest 校验。
function parseExpandedAssets(html){
  const assets=[],seen=new Set()
  const text=String(html||'')
  for(const m of text.matchAll(/href="(\/[^"]*\/releases\/download\/[^"]+)"/g)){
    const href=m[1].replace(/&amp;/g,'&')
    if(seen.has(href))continue
    seen.add(href)
    const name=decodeURIComponent(href.split('/').pop())
    // 该资产链接之后的近邻文本里找 sha256 摘要
    const near=text.slice(m.index,m.index+3000)
    const dm=near.match(/sha256:([0-9a-f]{64})/i)
    assets.push({name,browser_download_url:'https://github.com'+href,
      size:0,digest:dm?'sha256:'+dm[1].toLowerCase():''})
  }
  return assets
}
// HTTP 错误分类:限流(403/429 且额度耗尽或正文含 rate limit)与一般失败分开,
// 给用户看人话,不裸抛状态码。
function classifyHttpError(status,headers,body){
  const h=headers||{}
  const remaining=h['x-ratelimit-remaining']
  const rateLimited=(status===403||status===429)
    &&(String(remaining)==='0'||/rate limit/i.test(String(body||'')))
  if(rateLimited)return {kind:'rate-limit',
    message:'GitHub 接口限流（未认证额度已用完），稍后再试'}
  if(status===404)return {kind:'not-found',message:'GitHub 上未找到发行版信息'}
  return {kind:'http',message:'GitHub 服务暂时不可用（HTTP '+status+'），稍后再试'}
}
function classifyNetworkError(err){
  const code=err&&err.code||''
  if(/timed? ?out/i.test(String(err&&err.message||''))||code==='ETIMEDOUT')
    return {kind:'timeout',message:'检查更新超时，请检查网络后重试'}
  return {kind:'network',message:'网络连接失败，请检查网络后重试'}
}
// 版本解析:tag 形如 v1.3-20261224 / V1.7.18 / 1.7.18-beta -> [1,7,18]
function parseVersion(v){
  const m=String(v||'').trim().match(/v?(\d+)\.(\d+)(?:\.(\d+))?/i)
  if(!m)return null
  return [Number(m[1]),Number(m[2]),Number(m[3]||0)]
}
function compareVersion(a,b){
  const pa=parseVersion(a),pb=parseVersion(b)
  if(!pa||!pb)return 0
  for(let i=0;i<3;i++){if(pa[i]!==pb[i])return pa[i]>pb[i]?1:-1}
  return 0
}
const versionLabel=v=>{const p=parseVersion(v);return p?'V'+p.join('.'):String(v||'')}
// 选发行资产:优先 win64/windows zip,其次任意 zip;无 zip 返回 null(优雅提示)
function pickReleaseAsset(release){
  const assets=(release&&release.assets||[]).filter(a=>a&&/\.zip$/i.test(a.name||'')
    &&a.browser_download_url)
  if(!assets.length)return null
  return assets.find(a=>/win64|windows|win/i.test(a.name))||assets[0]
}
// 从 releases 列表判定:跳过 draft/prerelease,取版本号最高者与当前比较
function decideUpdate(currentVersion,releases){
  const list=(Array.isArray(releases)?releases:[])
    .filter(r=>r&&!r.draft&&!r.prerelease&&parseVersion(r.tag_name))
    .sort((a,b)=>compareVersion(b.tag_name,a.tag_name))
  if(!list.length)return {status:'no-release',current:versionLabel(currentVersion),
    message:'GitHub 暂无发行版（Releases 为空），当前版本继续使用'}
  const latest=list[0],latestVersion=versionLabel(latest.tag_name)
  const asset=pickReleaseAsset(latest)
  if(compareVersion(latest.tag_name,currentVersion)<=0)
    return {status:'latest',current:versionLabel(currentVersion),latest:latestVersion,
      message:'已是最新版本（GitHub 发行版 '+latestVersion+'）'}
  if(!asset)return {status:'no-asset',current:versionLabel(currentVersion),latest:latestVersion,
    message:'发现新版本 '+latestVersion+'，但该发行版没有可下载的 zip 资产，暂无法自动更新'}
  return {status:'update-available',current:versionLabel(currentVersion),latest:latestVersion,
    tag:latest.tag_name,name:latest.name||'',
    asset:{name:asset.name,size:asset.size||0,url:asset.browser_download_url,
      digest:String(asset.digest||'').replace(/^sha256:/i,'')||null},
    message:'发现新版本 '+latestVersion}
}
// 已知最新 tag 时的判定:不新于当前版直接判最新(无需资产信息);
// 新于当前版才需要资产,asset 为 null 表示资产信息还没取到/取不到。
function decideFromTag(currentVersion,tag,asset){
  if(!tag||!parseVersion(tag))
    return {status:'no-release',current:versionLabel(currentVersion),
      message:'GitHub 暂无发行版（Releases 为空），当前版本继续使用'}
  return decideUpdate(currentVersion,[{tag_name:tag,assets:asset?[asset]:[]}])
}
// 蓝点逻辑:有新版本且该版本未被点过才显示;点过一次(打开关于/检查更新)
// 后同一版本不再提示,更高版本再提示。
function shouldShowDot(state,decision){
  if(!decision||decision.status!=='update-available')return false
  const seen=state&&state.updateSeenVersion
  return !seen||compareVersion(decision.latest,seen)>0
}
function markSeen(state,decision){
  const next={...(state||{})}
  if(decision&&decision.latest)next.updateSeenVersion=decision.latest
  return next
}
// ===== 覆盖更新:独立后台 helper,彻底不依赖 PowerShell =====
// 历史根因一:PS 脚本文件 UTF-8 无 BOM 被 PS5.1 按 GBK 解码,中文路径乱码,
// 覆盖静默失败。结构性消除:解压与覆盖全在 Node 内完成,不经脚本文件、
// 不受执行策略 Restricted 影响、路径全程 Unicode。
// 历史根因二(V1.7.31 实测):helper 由安装目录自身的 exe 启动、加载安装
// 目录 resources/app 里的 updater 代码,Windows 不允许改名一个含正在
// 运行 exe/DLL 的目录,rename 恒 EPERM/EBUSY,重试多少次都没用。
// 结构性消除:helper 是独立轻量后台程序——把暂存新版 exe 及 Node 模式
// 必需运行时文件复制到 AppData 更新目录(安装目录与暂存新版目录之外)
// 再以 ELECTRON_RUN_AS_NODE=1 启动,updater 代码也加载暂存新版那份
// 副本。绝不从安装目录启动 helper 做改名覆盖;暂存包不完整就中止、
// 旧版不动。流程:后台 helper 就绪 -> 前台退出(超时未退由 helper
// 关闭前台进程)-> 等进程完全退出 -> 同路径同 exe 名替换(快捷方式/
// 任务栏/开始菜单指向不变,不重建不改指向)-> 重启新版;失败回退
// 旧版并重启旧版。
const fsp2=()=>require('node:fs').promises
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
// Windows 长路径:超过阈值加 \\?\ 前缀(仅绝对本地路径;UNC 用 \\?\UNC\)
function longPath(p){
  const path=require('node:path')
  const abs=path.resolve(String(p))
  if(process.platform!=='win32'||abs.length<240||abs.startsWith('\\\\?\\'))return abs
  if(abs.startsWith('\\\\'))return '\\\\?\\UNC\\'+abs.slice(2)
  return '\\\\?\\'+abs
}
// 文件系统错误 -> 人话(权限/占用/磁盘满/路径过长),不裸抛英文码。
// 占用与真权限必须分开说:Windows 上改名/锁定含运行中 exe 的目录报
// EPERM/EBUSY,那是文件被占用,不是没权限(V1.7.31 误报过);只有
// EACCES、非改名操作的 EPERM、预检不可写才报没有写入权限。
function humanFsError(e,ctx){
  const code=e&&e.code||''
  const where=ctx?('（'+ctx+'）'):''
  if(code==='ENOSPC')return '磁盘空间不足'+where+'，请清理磁盘后重试，程序未改动'
  if(code==='EBUSY'||code==='ELOCKED'
    ||(code==='EPERM'&&(e.syscall==='rename'||/覆盖|改名/.test(String(ctx||'')))))
    return '文件被占用'+where+'：程序文件正被运行中的进程或杀毒软件锁住，请完全退出程序（包括托盘图标）后重试，程序未改动'
  if(code==='EACCES'||code==='EPERM')
    return '没有写入权限'+where+'：安装目录可能只读或需要管理员权限，请把程序文件夹移到可写位置（如桌面/文档）后重试，程序未改动'
  if(code==='ENAMETOOLONG')return '安装路径过长'+where+'，请把程序文件夹移到较短路径后重试，程序未改动'
  if(code==='EXDEV')return '跨磁盘移动失败'+where+'，已中止更新，程序未改动，可重试'
  return null
}
async function retryFs(fn,tries,delayMs){
  let last
  for(let i=0;i<(tries||20);i++){
    try{return await fn()}catch(e){
      last=e
      if(!['EBUSY','EPERM','EACCES','ENOTEMPTY','EEXIST'].includes(e.code))throw e
      await sleep(delayMs||500)
    }
  }
  throw last
}
async function copyDir(src,dst){
  const fs=require('node:fs'),path=require('node:path'),fsp=fsp2()
  await fsp.mkdir(longPath(dst),{recursive:true})
  for(const e of await fsp.readdir(longPath(src),{withFileTypes:true})){
    const s2=path.join(src,e.name),d2=path.join(dst,e.name)
    if(e.isDirectory())await copyDir(s2,d2)
    else if(e.isFile())await retryFs(()=>fsp.copyFile(longPath(s2),longPath(d2)),10,400)
    // 符号链接/特殊文件不跟随,避免写出目标目录
  }
}
async function rmRetry(p){const fsp=fsp2()
  await retryFs(()=>fsp.rm(longPath(p),{recursive:true,force:true}),20,500)}
async function renameRetry(src,dst){const fsp=fsp2()
  await retryFs(()=>fsp.rename(longPath(src),longPath(dst)),30,600)}
const sameVolume=(a,b)=>{const path=require('node:path')
  return path.parse(path.resolve(a)).root.toLowerCase()
    ===path.parse(path.resolve(b)).root.toLowerCase()}
// 路径是否位于目录内(含目录本身);Windows 大小写不敏感
function isPathInside(child,dir){
  const path=require('node:path')
  const c=path.resolve(String(child)),d=path.resolve(String(dir))
  const norm=p=>process.platform==='win32'?p.toLowerCase():p
  return norm(c)===norm(d)||norm(c).startsWith(norm(d)+path.sep)
}
// Electron exe 以 Node 模式运行必需的同目录运行时文件(实测:缺
// icudtl.dat 直接报 ICU 错误退出;快照文件一并带上)。只复制这几件,
// helper 目录在 AppData,更新后由新版启动时清理。
const HELPER_RUNTIME_FILES=['icudtl.dat','snapshot_blob.bin','v8_context_snapshot.bin']
// 准备独立后台 helper:暂存新版 exe+运行时+暂存版 updater 代码复制到
// workDir 下的 helper 目录(必须在安装目录与暂存新版目录之外,否则
// 改名替换仍会被运行中的 helper 镜像挡住)。暂存包缺 exe/updater 时
// 抛人话错误中止,绝不回退到从安装目录启动。
async function prepareHelper({installDir,newDir,exeName,workDir,stamp}){
  const fs=require('node:fs'),path=require('node:path'),fsp=fsp2()
  const stagedExe=path.join(newDir,exeName)
  const stagedUpdater=path.join(newDir,'resources','app','updater.cjs')
  if(!fs.existsSync(longPath(stagedExe))||!fs.existsSync(longPath(stagedUpdater)))
    throw Object.assign(Error('更新暂存包不完整（缺新版程序文件），已中止更新，旧版未改动，可重试'),{human:true})
  const helperDir=path.join(workDir,'helper-'+(stamp||Date.now()))
  if(isPathInside(helperDir,installDir)||isPathInside(helperDir,newDir))
    throw Object.assign(Error('后台更新程序目录位置异常，已中止更新，旧版未改动，可重试'),{human:true})
  await fsp.mkdir(longPath(helperDir),{recursive:true})
  const helperExe=path.join(helperDir,exeName)
  const helperUpdater=path.join(helperDir,'updater.cjs')
  await retryFs(()=>fsp.copyFile(longPath(stagedExe),longPath(helperExe)),5,400)
  for(const f of HELPER_RUNTIME_FILES){
    const src=path.join(newDir,f)
    if(fs.existsSync(longPath(src)))
      await retryFs(()=>fsp.copyFile(longPath(src),longPath(path.join(helperDir,f))),5,400)
  }
  await fsp.copyFile(longPath(stagedUpdater),longPath(helperUpdater))
  return {helperDir,helperExe,helperUpdater}
}
// 原生 ZIP 解压:中央目录解析 + store/deflate(zlib),支持 ZIP64、UTF-8
// 文件名、长路径;拒绝路径穿越与符号链接条目。signal 可取消。
async function extractZip(zipPath,destDir,opts){
  const fs=require('node:fs'),path=require('node:path'),zlib=require('node:zlib')
  const fsp=fsp2(),o=opts||{}
  const fh=await fsp.open(longPath(zipPath),'r')
  try{
    const {size}=await fh.stat()
    const tailLen=Math.min(size,66000)
    const tail=Buffer.alloc(tailLen)
    await fh.read(tail,0,tailLen,size-tailLen)
    let eocd=-1
    for(let i=tailLen-22;i>=0;i--)if(tail.readUInt32LE(i)===0x06054b50){eocd=i;break}
    if(eocd<0)throw Error('zip 中央目录未找到')
    let count=tail.readUInt16LE(eocd+10)
    let cdSize=tail.readUInt32LE(eocd+12),cdOff=tail.readUInt32LE(eocd+16)
    if(count===0xffff||cdSize===0xffffffff||cdOff===0xffffffff){
      // ZIP64:定位器在 EOCD 前 20 字节
      const loc=eocd-20
      if(loc<0||tail.readUInt32LE(loc)!==0x07064b50)throw Error('zip64 定位失败')
      const z64off=Number(tail.readBigUInt64LE(loc+8))
      const z64=Buffer.alloc(56)
      await fh.read(z64,0,56,z64off)
      if(z64.readUInt32LE(0)!==0x06064b50)throw Error('zip64 目录未找到')
      count=Number(z64.readBigUInt64LE(32))
      cdSize=Number(z64.readBigUInt64LE(40));cdOff=Number(z64.readBigUInt64LE(48))
    }
    const cd=Buffer.alloc(cdSize)
    await fh.read(cd,0,cdSize,cdOff)
    const entries=[];let p=0
    for(let i=0;i<count&&p+46<=cd.length;i++){
      if(cd.readUInt32LE(p)!==0x02014b50)break
      const method=cd.readUInt16LE(p+10)
      let csize=cd.readUInt32LE(p+20),usize=cd.readUInt32LE(p+24)
      const nlen=cd.readUInt16LE(p+28),elen=cd.readUInt16LE(p+30),clen=cd.readUInt16LE(p+32)
      let lho=cd.readUInt32LE(p+42)
      const name=cd.toString('utf8',p+46,p+46+nlen)
      const extAttr=cd.readUInt32LE(p+38)
      // ZIP64 扩展字段 0x0001:usize/csize/lho 依次按需出现
      let ep=p+46+nlen;const eend=ep+elen
      while(ep+4<=eend){
        const tag=cd.readUInt16LE(ep),len=cd.readUInt16LE(ep+2)
        if(tag===0x0001){
          let q=ep+4
          if(usize===0xffffffff){usize=Number(cd.readBigUInt64LE(q));q+=8}
          if(csize===0xffffffff){csize=Number(cd.readBigUInt64LE(q));q+=8}
          if(lho===0xffffffff){lho=Number(cd.readBigUInt64LE(q));q+=8}
        }
        ep+=4+len
      }
      entries.push({name,method,csize,usize,lho,extAttr})
      p+=46+nlen+elen+clen
    }
    if(!entries.length)throw Error('zip 内无文件')
    await fsp.mkdir(longPath(destDir),{recursive:true})
    const destRoot=path.resolve(destDir)
    let done=0
    for(const e of entries){
      if(o.signal&&o.signal.aborted)
        throw Object.assign(Error('已取消解压'),{code:'UPDATE_CANCELLED'})
      const rel=e.name.replace(/\\/g,'/')
      if(!rel||rel.endsWith('/')){done++;continue}
      if(rel.startsWith('/')||/^[a-zA-Z]:/.test(rel)||rel.split('/').includes('..'))
        throw Error('zip 含非法路径条目: '+e.name)
      if(((e.extAttr>>>16)&0o170000)===0o120000)throw Error('zip 含符号链接条目: '+e.name)
      const dest=path.join(destRoot,...rel.split('/'))
      if(!path.resolve(dest).startsWith(destRoot+path.sep))
        throw Error('zip 条目越界: '+e.name)
      const lh=Buffer.alloc(30)
      await fh.read(lh,0,30,e.lho)
      if(lh.readUInt32LE(0)!==0x04034b50)throw Error('zip 本地头损坏: '+e.name)
      const dataOff=e.lho+30+lh.readUInt16LE(26)+lh.readUInt16LE(28)
      await fsp.mkdir(longPath(path.dirname(dest)),{recursive:true})
      const out=fs.createWriteStream(longPath(dest))
      await new Promise((resolve,reject)=>{
        const input=fs.createReadStream(longPath(zipPath),
          {start:dataOff,end:dataOff+e.csize-1})
        let stream=input
        if(e.method===8)stream=input.pipe(zlib.createInflateRaw())
        else if(e.method!==0)return reject(Error('zip 压缩方法不支持: '+e.method))
        input.on('error',reject);stream.on('error',reject);out.on('error',reject)
        out.on('finish',resolve)
        stream.pipe(out)
      })
      done++
      if(o.onProgress)o.onProgress({done,total:entries.length,name:e.name})
    }
    return {entries:entries.length}
  }finally{await fh.close().catch(()=>{})}
}
// 更新预检:磁盘空间/目录可写/模式判定。问题在下载前就人话报出,
// 不下完 146MB 才发现装不了。needBytes 含 zip+解压+备份余量由调用方给。
async function preflightUpdate({installDir,workDir,needBytes}){
  const fs=require('node:fs'),path=require('node:path'),fsp=fsp2()
  const parent=path.dirname(path.resolve(installDir))
  const probe=async dir=>{
    try{
      await fsp.mkdir(longPath(dir),{recursive:true})
      const f=path.join(dir,'.muse-update-probe-'+process.pid)
      await fsp.writeFile(longPath(f),'ok');await fsp.rm(longPath(f),{force:true})
      return true
    }catch{return false}
  }
  const parentWritable=await probe(parent)
  const installWritable=await probe(installDir)
  const workWritable=await probe(workDir)
  let free=null
  try{const st=await fsp.statfs(longPath(parent));free=Number(st.bavail)*Number(st.bsize)}catch{}
  const errors=[]
  if(!workWritable)errors.push('更新暂存目录不可写（数据目录可能被重定向或权限受限），请检查后重试，程序未改动')
  if(!parentWritable&&!installWritable)
    errors.push('安装目录不可写：程序可能装在只读位置或需要管理员权限，请把整个程序文件夹移到可写位置（如桌面/文档）后重试，程序未改动')
  if(free!==null&&needBytes&&free<needBytes)
    errors.push('磁盘空间不足：更新约需 '+formatBytes(needBytes)+'，当前可用 '+formatBytes(free)+'，请清理磁盘后重试，程序未改动')
  return {ok:!errors.length,errors,parentWritable,installWritable,workWritable,
    free,mode:parentWritable?'rename':'copy'}
}
// 覆盖执行(独立后台 helper 内运行,helper 镜像在安装/暂存目录之外):
// 就绪 -> 前台退出(宽限后仍未退由 helper 关闭前台进程)-> 等完全退出
// -> 同路径同 exe 名换入新版 -> 校验版本 -> 成功清理并重启新版;
// 失败回退旧版并重启旧版。rename 模式同卷目录改名(占用重试);
// copy 模式跨卷/父目录只读时逐文件拷贝覆盖,备份在 AppData。
// 同路径同名覆盖使已有快捷方式/任务栏/开始菜单指向原样有效,
// 不重建、不改指向。
async function applyUpdate(cfg){
  const fs=require('node:fs'),path=require('node:path'),fsp=fsp2()
  const log=m=>{try{fs.appendFileSync(longPath(cfg.logFile),
    new Date().toISOString()+' '+m+'\n')}catch{}}
  const writeResult=(ok,msg)=>{try{fs.writeFileSync(longPath(cfg.resultFile),
    JSON.stringify({ok:!!ok,message:String(msg||''),
      version:cfg.expectedVersion||'',at:new Date().toISOString()}))}catch{}}
  const launch=()=>{
    if(cfg.launch===false)return
    try{
      const {spawn}=require('node:child_process')
      const exe=path.join(cfg.installDir,cfg.exeName)
      if(fs.existsSync(longPath(exe))){
        log('launch '+exe)
        // helper 自身带 ELECTRON_RUN_AS_NODE=1,重启新版必须去掉,
        // 否则新版 exe 以 Node 模式空转退出、界面根本不打开
        const env={...process.env};delete env.ELECTRON_RUN_AS_NODE
        spawn(exe,[],{detached:true,stdio:'ignore',cwd:cfg.installDir,env}).unref()
      }else log('launch skipped, exe missing: '+exe)
    }catch(e){log('launch failed: '+e.message)}
  }
  // 结构性守卫:helper 镜像若在安装目录或暂存新版目录内,改名替换必被
  // Windows 挡住。此时不写 ready/result、不重启——前台还在运行,靠
  // ready 超时报人话错误并保持旧版,绝不硬闯改名。
  if(isPathInside(process.execPath,cfg.installDir)
    ||isPathInside(process.execPath,cfg.newDir)){
    log('helper inside install/staging dir, abort: '+process.execPath)
    return {ok:false,helperInside:true,
      message:'后台更新程序位置异常，已中止更新，旧版未改动，可重试'}
  }
  log('helper pid '+process.pid+' exe '+process.execPath+' cwd '+process.cwd())
  try{fs.mkdirSync(path.dirname(cfg.readyFile),{recursive:true})
    fs.writeFileSync(longPath(cfg.readyFile),'ready')}catch{}
  const pidAlive=pid=>{if(!pid||pid===process.pid)return false
    try{process.kill(pid,0);return true}catch(e){return e.code==='EPERM'}}
  try{
    log('wait pid '+cfg.pid+' mode='+(cfg.mode||'rename'))
    // 前台收到 ready 后自行保存状态并退出(单实例锁随进程退出释放);
    // 宽限期后仍未退,由后台 helper 关闭前台进程再替换,不无限等。
    const graceDeadline=Date.now()+(cfg.closeGraceMs===undefined?20000:cfg.closeGraceMs)
    while(pidAlive(cfg.pid)&&Date.now()<graceDeadline)await sleep(400)
    if(pidAlive(cfg.pid)){
      log('foreground still running, closing pid '+cfg.pid)
      try{process.kill(cfg.pid)}catch(e){log('close foreground failed: '+e.message)}
    }
    const deadline=Date.now()+(cfg.waitMs||90000)
    while(pidAlive(cfg.pid)&&Date.now()<deadline)await sleep(400)
    if(!pidAlive(cfg.pid))log('foreground exited pid '+cfg.pid)
    await sleep(cfg.settleMs===undefined?800:cfg.settleMs)
    if(pidAlive(cfg.pid))
      throw Object.assign(Error('程序未能完全退出，已中止更新，旧版未改动，请完全退出后重试'),{human:true,keepRunning:true})
    const newExe=path.join(cfg.newDir,cfg.exeName)
    if(!fs.existsSync(longPath(newExe)))
      throw Object.assign(Error('更新暂存包不完整，已中止更新，旧版未改动，可重试'),{human:true})
    const verify=async dir=>{
      const pkg=JSON.parse(await fsp.readFile(
        longPath(path.join(dir,'resources','app','package.json')),'utf8'))
      const want=String(cfg.expectedVersion||'').replace(/^v/i,'')
      if(want&&String(pkg.version)!==want)
        throw Error('installed version '+pkg.version+' != expected '+want)
    }
    if(cfg.mode==='copy'){
      await rmRetry(cfg.backupDir)
      await copyDir(cfg.installDir,cfg.backupDir)
      try{
        for(const e of await fsp.readdir(longPath(cfg.installDir)))
          await rmRetry(path.join(cfg.installDir,e))
        await copyDir(cfg.newDir,cfg.installDir)
        await verify(cfg.installDir)
      }catch(e){
        log('copy swap failed, rollback: '+e.message)
        for(const e2 of await fsp.readdir(longPath(cfg.installDir)).catch(()=>[]))
          await rmRetry(path.join(cfg.installDir,e2)).catch(()=>{})
        await copyDir(cfg.backupDir,cfg.installDir)
        throw e
      }
    }else{
      await rmRetry(cfg.backupDir)
      await renameRetry(cfg.installDir,cfg.backupDir)
      try{
        await renameRetry(cfg.newDir,cfg.installDir)
        await verify(cfg.installDir)
      }catch(e){
        log('rename swap failed, rollback: '+e.message)
        await rmRetry(cfg.installDir).catch(()=>{})
        await renameRetry(cfg.backupDir,cfg.installDir)
        throw e
      }
    }
    log('updated ok, cleanup backup and staging')
    await rmRetry(cfg.backupDir).catch(e=>log('backup cleanup failed: '+e.message))
    for(const x of cfg.cleanupPaths||[])await rmRetry(x).catch(()=>{})
    writeResult(true,'updated')
    launch()
    return {ok:true}
  }catch(e){
    const human=e.human?e.message:(humanFsError(e,'覆盖更新')
      ||('更新覆盖失败：'+String(e.message||e)+'，已回退旧版，可重试'))
    log('update failed: '+(e.stack||e.message))
    writeResult(false,human)
    await rmRetry(cfg.newDir).catch(()=>{})
    for(const x of cfg.cleanupPaths||[])await rmRetry(x).catch(()=>{})
    if(!e.keepRunning)launch()
    return {ok:false,message:human}
  }
}
// helper 入口:配置文件 UTF-8 JSON(路径不经命令行/脚本编码)
async function runApplyHelper(configPath){
  const fs=require('node:fs')
  const cfg=JSON.parse(fs.readFileSync(longPath(configPath),'utf8'))
  const r=await applyUpdate(cfg)
  try{fs.rmSync(longPath(configPath),{force:true})}catch{}
  return r
}
// ===== V1.7.27:异步流式下载/校验(不阻塞主进程,可取消,带进度)=====
// 根因回顾:旧版渲染层全局 busy 锁住整个界面等 install 返回,主进程解压
// 又用 同步子进程阻塞;下载必须后台任务化,进度推送,取消可达。
function formatBytes(n){
  const v=Number(n)||0
  if(v<1024)return v+' B'
  if(v<1024*1024)return (v/1024).toFixed(1)+' KB'
  if(v<1024*1024*1024)return (v/1048576).toFixed(1)+' MB'
  return (v/1073741824).toFixed(2)+' GB'
}
const UPDATE_PHASES={idle:'',downloading:'下载中',verifying:'校验中',
  extracting:'解压中',staging:'准备覆盖更新',restarting:'即将重启',
  error:'更新失败',cancelled:'已取消更新'}
const updatePhaseLabel=phase=>UPDATE_PHASES[phase]||''
const isUpdateActive=phase=>['downloading','verifying','extracting','staging','restarting'].includes(phase)
const isUpdateCancellable=phase=>['downloading','verifying','extracting'].includes(phase)
function progressPercent(received,total){
  if(!total||total<=0)return null
  return Math.max(0,Math.min(100,Math.floor(received/total*100)))
}
// 流式下载到文件:跟随重定向,onProgress({received,total,speed}) 节流回调,
// signal(AbortSignal) 取消时销毁请求与写流并以 AbortError 拒绝;不删文件
// (调用方负责清理半成品)。全程异步,主进程事件循环不被占住。
// 代理:环境变量 HTTPS_PROXY/HTTP_PROXY(系统代理由 Electron net 通道处理,
// 见 workbench 检查更新;下载走此处时认环境代理)。返回 URL 或 null。
function proxyFromEnv(env){
  const e=env||process.env
  const v=e.HTTPS_PROXY||e.https_proxy||e.HTTP_PROXY||e.http_proxy||e.ALL_PROXY||e.all_proxy
  if(!v)return null
  try{return new URL(/^https?:\/\//i.test(v)?v:'http://'+v)}catch{return null}
}
// 单次尝试:支持 Range 续传(part 已有字节),代理 CONNECT/绝对 URI。
function downloadOnce(url,dest,opts,already){
  const o=opts||{}
  const fs=require('node:fs')
  return new Promise((resolve,reject)=>{
    let settled=false,req=null,out=null,received=already||0,total=o.total||0
    const started=Date.now();let lastPush=0,lastBytes=received,lastAt=started,speed=0
    const fail=e=>{if(settled)return;settled=true
      try{req&&req.destroy()}catch{}
      try{out&&out.destroy()}catch{}
      reject(e)}
    const onAbort=()=>fail(Object.assign(Error('已取消下载'),
      {name:'AbortError',code:'UPDATE_CANCELLED'}))
    if(o.signal){
      if(o.signal.aborted)return onAbort()
      o.signal.addEventListener('abort',onAbort,{once:true})
    }
    const push=force=>{
      if(!o.onProgress)return
      const now=Date.now()
      if(!force&&now-lastPush<200)return
      const dt=(now-lastAt)/1000
      if(dt>=0.2){speed=Math.max(0,Math.round((received-lastBytes)/dt));lastBytes=received;lastAt=now}
      lastPush=now
      o.onProgress({received,total,speed,
        percent:progressPercent(received,total),elapsedMs:now-started})
    }
    const handleRes=(res,u,depth)=>{
      if([301,302,303,307,308].includes(res.statusCode)&&res.headers.location&&depth<5){
        res.resume();return get(new URL(res.headers.location,u).href,depth+1)}
      if(res.statusCode===416&&already>0){res.resume()
        return fail(Object.assign(Error('range unsatisfiable'),{code:'RANGE_BAD'}))}
      if(res.statusCode!==200&&res.statusCode!==206){res.resume()
        return fail(Object.assign(Error('下载失败'),{status:res.statusCode,
          classified:classifyHttpError(res.statusCode,res.headers,'')}))}
      if(res.statusCode===200&&already>0)received=0 // 服务器不支持续传,从头来
      const len=Number(res.headers['content-length'])
      if(len>0)total=res.statusCode===206?received+len:len
      out=fs.createWriteStream(dest,{flags:res.statusCode===206?'a':'w'})
      out.on('error',fail)
      res.on('data',c=>{received+=c.length;push(false)})
      res.on('error',fail)
      res.on('aborted',()=>fail(Object.assign(Error('下载中断'),
        {code:'ECONNRESET',classified:classifyNetworkError({code:'ECONNRESET',message:'aborted'})})))
      res.pipe(out)
      out.on('finish',()=>{if(settled)return;settled=true;push(true)
        out.close(()=>resolve({received,total}))})
    }
    const get=(u,depth)=>{
      const target=new URL(u)
      const headers={...(o.headers||{})}
      if(already>0&&depth===0)headers.Range='bytes='+already+'-'
      const proxy=o.proxy===undefined?proxyFromEnv():o.proxy
      const timeout=o.timeout||120000
      const wire=(lib,options,agent)=>{
        req=lib.request(options,res=>handleRes(res,u,depth))
        req.setTimeout(timeout,()=>fail(Object.assign(Error('下载超时'),
          {code:'ETIMEDOUT',classified:classifyNetworkError({code:'ETIMEDOUT',message:'timeout'})})))
        req.on('error',e=>{if(o.signal&&o.signal.aborted)return onAbort();fail(e)})
        req.end()
      }
      if(proxy&&target.protocol==='https:'){
        // HTTP 代理 CONNECT 隧道 + TLS
        const http=require('node:http'),tls=require('node:tls'),https=require('node:https')
        const auth=proxy.username?{ 'Proxy-Authorization':'Basic '
          +Buffer.from(decodeURIComponent(proxy.username)+':'
            +decodeURIComponent(proxy.password||'')).toString('base64')}:{}
        req=http.request({host:proxy.hostname,port:proxy.port||80,method:'CONNECT',
          path:target.hostname+':'+(target.port||443),headers:auth,timeout})
        req.on('connect',(res,socket)=>{
          if(res.statusCode!==200){socket.destroy()
            return fail(Object.assign(Error('代理连接失败（HTTP '+res.statusCode+'）'),
              {classified:{kind:'proxy',message:'代理连接失败，请检查代理设置后重试'}}))}
          const tlsSocket=tls.connect({socket,servername:target.hostname})
          tlsSocket.on('error',fail)
          wire(https,{host:target.hostname,path:target.pathname+target.search,
            headers,agent:new https.Agent({socket:tlsSocket})})
        })
        req.on('timeout',()=>fail(Object.assign(Error('下载超时'),
          {code:'ETIMEDOUT',classified:classifyNetworkError({code:'ETIMEDOUT',message:'timeout'})})))
        req.on('error',e=>{if(o.signal&&o.signal.aborted)return onAbort();fail(e)})
        req.end()
      }else if(proxy&&target.protocol==='http:'){
        const http=require('node:http')
        wire(http,{host:proxy.hostname,port:proxy.port||80,path:u,headers})
      }else{
        const lib=require(target.protocol==='http:'?'node:http':'node:https')
        wire(lib,{host:target.hostname,port:target.port||undefined,
          path:target.pathname+target.search,headers})
      }
    }
    get(url,0)
  })
}
// 流式下载到文件:断点续传(.part)+自动重试(网络中断/超时),进度回调,
// signal 取消。成功才把 .part 改名为 dest;失败保留 .part 供下次续传
// (调用方决定清理)。全程异步,主进程事件循环不被占住。
async function downloadToFile(url,dest,opts){
  const o=opts||{},fs=require('node:fs'),fsp=fsp2()
  const part=dest+'.part'
  const attempts=o.attempts||3
  let lastErr=null
  for(let i=0;i<attempts;i++){
    if(o.signal&&o.signal.aborted)
      throw Object.assign(Error('已取消下载'),{name:'AbortError',code:'UPDATE_CANCELLED'})
    let already=0
    try{already=(await fsp.stat(longPath(part))).size}catch{}
    if(o.total&&already>o.total){await fsp.rm(longPath(part),{force:true}).catch(()=>{});already=0}
    try{
      const r=await downloadOnce(url,part,o,already)
      if(o.total&&r.received<o.total)
        throw Object.assign(Error('下载中断'),{code:'ECONNRESET',
          classified:classifyNetworkError({code:'ECONNRESET',message:'short'})})
      await fsp.rm(longPath(dest),{force:true}).catch(()=>{})
      await renameRetry(part,dest)
      return r
    }catch(e){
      lastErr=e
      if(e.code==='UPDATE_CANCELLED')throw e
      if(e.code==='RANGE_BAD'){await fsp.rm(longPath(part),{force:true}).catch(()=>{});continue}
      const retryable=!e.status||e.status>=500||e.status===408||e.status===429
      if(!retryable||i===attempts-1)throw e
      await sleep(800*(i+1))
    }
  }
  throw lastErr
}
// 流式 SHA256:大文件不整读进内存、不阻塞;signal 可取消。
function hashFile(file,signal){
  const fs=require('node:fs'),crypto=require('node:crypto')
  return new Promise((resolve,reject)=>{
    const hash=crypto.createHash('sha256')
    const input=fs.createReadStream(file)
    const onAbort=()=>{input.destroy();reject(Object.assign(
      Error('已取消校验'),{name:'AbortError',code:'UPDATE_CANCELLED'}))}
    if(signal){
      if(signal.aborted)return onAbort()
      signal.addEventListener('abort',onAbort,{once:true})
    }
    input.on('data',c=>hash.update(c))
    input.on('error',reject)
    input.on('end',()=>resolve(hash.digest('hex')))
  })
}
module.exports={REPO,RELEASES_URL,LATEST_URL,ATOM_URL,expandedAssetsUrl,
  apiReleaseByTagUrl,userAgent,parseLatestTag,parseAtomTags,parseExpandedAssets,
  classifyHttpError,classifyNetworkError,parseVersion,compareVersion,versionLabel,
  pickReleaseAsset,decideUpdate,decideFromTag,shouldShowDot,markSeen,
  longPath,humanFsError,isPathInside,prepareHelper,extractZip,preflightUpdate,applyUpdate,runApplyHelper,proxyFromEnv,
  formatBytes,updatePhaseLabel,isUpdateActive,isUpdateCancellable,progressPercent,
  downloadToFile,hashFile}
