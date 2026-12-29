'use strict'
// 检查更新:GitHub Releases 核对 + 下载覆盖更新(纯逻辑可单测,IO 注入)。
// 仓库 Lnta-Li/muse-collaboration-platform;当前发行版资产为 win64 zip,
// 内含 多AI协作平台.exe + resources/app。用户数据在 %LOCALAPPDATA% 不动。
const REPO='Lnta-Li/muse-collaboration-platform'
const RELEASES_URL='https://api.github.com/repos/'+REPO+'/releases?per_page=10'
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
module.exports={REPO,RELEASES_URL,parseVersion,compareVersion,versionLabel,
  pickReleaseAsset,decideUpdate,shouldShowDot,markSeen,buildUpdateScript}
