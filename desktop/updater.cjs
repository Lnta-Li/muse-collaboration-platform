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
// 覆盖更新脚本(PowerShell):等旧进程退出 -> 备份当前目录 -> 换入新目录 ->
// 失败回退备份 -> 启动新 exe。只动程序目录,不碰 %LOCALAPPDATA% 用户数据。
function buildUpdateScript({pid,installDir,newDir,backupDir,exeName,logFile}){
  const q=s=>"'"+String(s).replace(/'/g,"''")+"'"
  return [
    '$ErrorActionPreference="Stop"',
    'function Log($m){Add-Content -LiteralPath '+q(logFile)+' -Value ((Get-Date -Format o)+" "+$m)}',
    'try{',
    ' Log "wait pid '+Number(pid)+'"',
    ' while(Get-Process -Id '+Number(pid)+' -ErrorAction SilentlyContinue){Start-Sleep -Milliseconds 400}',
    ' Start-Sleep -Milliseconds 800',
    ' if(Test-Path -LiteralPath '+q(backupDir)+'){Remove-Item -LiteralPath '+q(backupDir)+' -Recurse -Force}',
    ' Log "backup current"',
    ' Move-Item -LiteralPath '+q(installDir)+' -Destination '+q(backupDir),
    ' try{',
    '  Move-Item -LiteralPath '+q(newDir)+' -Destination '+q(installDir),
    ' }catch{',
    '  Log ("swap failed, rollback: "+$_.Exception.Message)',
    '  if(Test-Path -LiteralPath '+q(installDir)+'){Remove-Item -LiteralPath '+q(installDir)+' -Recurse -Force}',
    '  Move-Item -LiteralPath '+q(backupDir)+' -Destination '+q(installDir),
    '  throw',
    ' }',
    ' Log "updated ok"',
    ' Start-Process -FilePath (Join-Path '+q(installDir)+' '+q(exeName)+')',
    '}catch{',
    ' Log ("update failed: "+$_.Exception.Message)',
    ' $exe=Join-Path '+q(installDir)+' '+q(exeName),
    ' if(Test-Path -LiteralPath $exe){Start-Process -FilePath $exe}',
    '}'
  ].join('\r\n')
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
function downloadToFile(url,dest,opts){
  const o=opts||{}
  const fs=require('node:fs')
  return new Promise((resolve,reject)=>{
    let settled=false,req=null,out=null,received=0,total=o.total||0
    const started=Date.now();let lastPush=0,lastBytes=0,lastAt=started,speed=0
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
      if(dt>=0.2){speed=Math.round((received-lastBytes)/dt);lastBytes=received;lastAt=now}
      lastPush=now
      o.onProgress({received,total,speed,
        percent:progressPercent(received,total),
        elapsedMs:now-started})
    }
    const get=(u,depth)=>{
      let lib
      try{lib=require(u.startsWith('http:')?'node:http':'node:https')}
      catch(e){return fail(e)}
      req=lib.get(u,{headers:o.headers||{},timeout:o.timeout||120000},res=>{
        if([301,302,303,307,308].includes(res.statusCode)&&res.headers.location&&depth<5){
          res.resume();return get(new URL(res.headers.location,u).href,depth+1)}
        if(res.statusCode!==200){res.resume()
          return fail(Object.assign(Error('下载失败'),{status:res.statusCode,
            classified:classifyHttpError(res.statusCode,res.headers,'')}))}
        const len=Number(res.headers['content-length'])
        if(len>0)total=len
        out=fs.createWriteStream(dest)
        out.on('error',fail)
        res.on('data',c=>{received+=c.length;push(false)})
        res.on('error',fail)
        res.pipe(out)
        out.on('finish',()=>{if(settled)return;settled=true;push(true)
          out.close(()=>resolve({received,total}))})
      })
      req.on('timeout',()=>fail(Object.assign(Error('下载超时'),
        {code:'ETIMEDOUT',classified:classifyNetworkError({code:'ETIMEDOUT',message:'timeout'})})))
      req.on('error',e=>{if(o.signal&&o.signal.aborted)return onAbort();fail(e)})
    }
    get(url,0)
  })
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
  pickReleaseAsset,decideUpdate,decideFromTag,shouldShowDot,markSeen,buildUpdateScript,
  formatBytes,updatePhaseLabel,isUpdateActive,isUpdateCancellable,progressPercent,
  downloadToFile,hashFile}
