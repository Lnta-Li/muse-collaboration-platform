# 多AI协作平台 免安装发行版打包脚本
# 用法: powershell -NoProfile -ExecutionPolicy Bypass -File 打包发行版.ps1 [-Version V1.7.32] [-OutputDir <目录> [-ZipName <文件名>]]
# 版本号单一数据源是 desktop/package.json,不传 -Version 时读它;
# 传 -Version 只改包内版本号(源码不动,如备高一版更新包供系统更新实测)。
# 传 -OutputDir 时只把 zip 写到该目录,不动发行版目录、不要求程序退出。
param([ValidatePattern('^V[0-9]+\.[0-9]+(?:\.[0-9]+)?$')][string]$Version = '',
      [string]$OutputDir = '', [string]$ZipName = '')
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$desktop = Join-Path $root 'desktop'
if (-not $Version) {
  $pkgVer = (Get-Content -LiteralPath (Join-Path $desktop 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version
  if ($pkgVer -notmatch '^[0-9]+\.[0-9]+(?:\.[0-9]+)?$') { throw "desktop/package.json 版本号异常: $pkgVer" }
  $Version = "V$pkgVer"
}
$dist = Join-Path $desktop 'node_modules\electron\dist'
$date = Get-Date -Format 'yyyyMMdd'
$name = '多AI协作平台'
$outRoot = Join-Path $root '发行版'
New-Item -ItemType Directory -Path $outRoot -Force | Out-Null
if ((Get-Item -LiteralPath $outRoot).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw '发行目录不可为链接' }
$live = Join-Path $outRoot $name
$bundle = "$live.zip"
if (-not (Test-Path (Join-Path $dist 'electron.exe'))) { throw "找不到 Electron 本体: $dist" }
function Confirm-ReleaseIdle {
  if (Get-Process -Name $name -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq (Join-Path $live "$name.exe") }) {
    throw '请保存草稿并正常退出当前发行版后再更新。'
  }
}
if (-not $OutputDir) { Confirm-ReleaseIdle }
# 项目规则:只保留最终版本。构建暂存放系统临时目录,不进发行版目录,结束必清理。
$tempRoot = $env:TEMP
if (-not $tempRoot -or -not (Test-Path -LiteralPath $tempRoot)) { $tempRoot = [IO.Path]::GetTempPath() }
$stage = Join-Path $tempRoot ('muse-platform-build-' + [guid]::NewGuid().ToString('N'))
$out = Join-Path $stage $name
$zip = "$out.zip"
$old = Join-Path $stage 'previous'
$oldZip = "$old.zip"
New-Item -ItemType Directory -Path $out -Force | Out-Null
$stage = (Resolve-Path -LiteralPath $stage).Path
if ((Split-Path $stage -Parent) -ne (Resolve-Path -LiteralPath $tempRoot).Path) { throw '临时路径异常' }
function Move-DirAny($src,$dst){
  # 跨卷 Directory.Move 会失败:同卷改名,跨卷拷贝后删源
  if ([IO.Path]::GetPathRoot($src) -eq [IO.Path]::GetPathRoot($dst)) { [IO.Directory]::Move($src,$dst) }
  else { Copy-Item -LiteralPath $src -Destination $dst -Recurse -Force; Remove-Item -LiteralPath $src -Recurse -Force }
}
function Move-FileAny($src,$dst){
  if ([IO.Path]::GetPathRoot($src) -eq [IO.Path]::GetPathRoot($dst)) { [IO.File]::Move($src,$dst) }
  else { Copy-Item -LiteralPath $src -Destination $dst -Force; Remove-Item -LiteralPath $src -Force }
}
try {

# 1. Electron 本体
Copy-Item -Path (Join-Path $dist '*') -Destination $out -Recurse -Force
# exe 改名
if (Test-Path (Join-Path $out '多AI协作平台.exe')) { Remove-Item -LiteralPath (Join-Path $out 'electron.exe') -Force } else { Rename-Item -LiteralPath (Join-Path $out 'electron.exe') -NewName '多AI协作平台.exe' }
# 删除默认应用，换成我们的 app
Remove-Item -LiteralPath (Join-Path $out 'resources\default_app.asar') -Force -ErrorAction SilentlyContinue
# locales 只保留中文和英文，减小体积
Get-ChildItem -LiteralPath (Join-Path $out 'locales') -File |
  Where-Object { $_.Name -notin @('zh-CN.pak','en-US.pak') } |
  Remove-Item -Force

# 2. 应用运行必需文件 -> resources\app
$app = Join-Path $out 'resources\app'
New-Item -ItemType Directory -Path $app -Force | Out-Null
$files = @(
  'workbench.cjs','member-views.cjs','app-settings.cjs','app-icon.cjs','updater.cjs','accounts.cjs','quota.cjs','providers.cjs','reader.cjs','schedule.cjs',
  'sessions.cjs','alerts.cjs','downloads.cjs','portrait-preload.cjs','menu.cjs','menu-preload.cjs','menu.html','signin.cjs','automation.cjs','automation-cli.cjs','automation-core.cjs','window-policy.cjs','vault.cjs','observe.cjs','preload.cjs',
  'workspace.html','workspace.css','workspace.js','settings.js','browser.html','browser.css','browser.js','browser-preload.cjs','browser-store.cjs','relay-client.cjs','panel.html','panel.js','panel-preload.cjs'
)
foreach ($f in $files) {
  $src = Join-Path $desktop $f
  if (-not (Test-Path $src)) { throw "缺运行必需文件: $src" }
  Copy-Item -LiteralPath $src -Destination $app -Force
}
Copy-Item -LiteralPath (Join-Path $desktop 'assets') -Destination $app -Recurse -Force
# 浏览器控制安装包模板:复制安装包功能运行时从 resources/app/install/browser-control 读取,缺一文件即打包失败
$installTpl = Join-Path $desktop 'install\browser-control'
foreach ($f in @('README.md','SKILL.md','skill.yaml','bin\browser_control.py')) {
  if (-not (Test-Path -LiteralPath (Join-Path $installTpl $f))) { throw "缺安装包模板文件: $f (desktop/install/browser-control)" }
}
Copy-Item -LiteralPath (Join-Path $desktop 'install') -Destination $app -Recurse -Force
foreach ($f in @('README.md','SKILL.md','skill.yaml','bin\browser_control.py')) {
  if (-not (Test-Path -LiteralPath (Join-Path $app "install\browser-control\$f"))) { throw "发行包缺安装包模板: install/browser-control/$f" }
}
# 运行时引用完整性:resources/app 内每个相对 require/preload 引用都必须存在
foreach ($srcFile in Get-ChildItem -LiteralPath $app -File -Include *.cjs,*.js) {
  $text = Get-Content -LiteralPath $srcFile.FullName -Raw -Encoding UTF8
  foreach ($m in [regex]::Matches($text, "require\(['\""]\./([A-Za-z0-9_-]+\.cjs)['\""]\)")) {
    if (-not (Test-Path (Join-Path $app $m.Groups[1].Value))) {
      throw "发行包缺运行时模块: $($m.Groups[1].Value) (被 $($srcFile.Name) 引用,请同步打包白名单)"
    }
  }
  foreach ($m in [regex]::Matches($text, "'([A-Za-z0-9_-]+-(?:preload)\.cjs|observe\.cjs)'")) {
    if (-not (Test-Path (Join-Path $app $m.Groups[1].Value))) {
      throw "发行包缺 preload 文件: $($m.Groups[1].Value) (被 $($srcFile.Name) 引用)"
    }
  }
}
# package.json: 入口指向 workbench.cjs
$pkg = [ordered]@{
  name = 'muse-collaboration-workbench'
  productName = '多AI协作平台'
  version = ($Version -replace '^V','')
  main = 'workbench.cjs'
} | ConvertTo-Json
[IO.File]::WriteAllText((Join-Path $app 'package.json'), $pkg, [Text.UTF8Encoding]::new($false))

# 3. 使用说明
$readme = @"
多AI协作平台 $Version 免安装版（$date）

使用方法：
1. 把整个文件夹拷到任意 Windows 电脑（不要只拷 exe，旁边的文件都要在）。
2. 双击「多AI协作平台.exe」即可打开，不需要安装 Node 或其他软件。
3. 首次打开是全新环境，账号需要重新登录；点协作中心「添加账号」或顶栏「＋」添加。

4. 内建浏览器为多标签（每标签绑定成员身份，标签显示账号名与颜色）；地址栏合并网址/百度搜索，历史（Ctrl+H）、收藏、下载（Ctrl+J）在顶栏右侧，三横杠菜单含缩放/查找/系统浏览器打开/清除数据。协作中心 → 设置 → 下载与保存位置 可选默认目录或每次询问。
5. 新消息提醒可点击切换成员。已改密码可在安全密码箱确认更新。

说明：
- 账号登录态、额度记录、密码箱保存在本机 %LOCALAPPDATA%\MuseCollaborationLab\v1，不随文件夹迁移，换电脑需重新登录。
- 删除本文件夹即卸载程序；如需连数据一起清，另删上面的数据目录。
- 本发行包不含任何账号/登录/密码数据；但在已用过开发版的同一台电脑上打开，会共用该电脑已有的本地数据目录，所以能看到已有账号。拷到别的电脑是全新环境。
- 开发版与发行版同机只能开一个（单实例），先开的那个在运行，再双击另一个只会把已有窗口带到前台。
"@
[IO.File]::WriteAllText((Join-Path $out '使用说明.txt'), $readme, [Text.UTF8Encoding]::new($false))

$managed = @(Get-ChildItem -LiteralPath $out -File -Recurse -Force | ForEach-Object { $_.FullName.Substring($out.Length+1) })
[IO.File]::WriteAllText((Join-Path $out 'release-files.json'), (ConvertTo-Json -InputObject $managed), [Text.UTF8Encoding]::new($false))

# 4. 压缩
Compress-Archive -LiteralPath $out -DestinationPath $zip -CompressionLevel Optimal

if ($OutputDir) {
  # 只出 zip:不触碰发行版目录与正在运行的程序
  New-Item -ItemType Directory -Path $OutputDir -Force | Out-Null
  if (-not $ZipName) { $ZipName = "muse-collaboration-platform-v$($Version -replace '^V','')-win64.zip" }
  $destZip = Join-Path $OutputDir $ZipName
  if (Test-Path -LiteralPath $destZip) { Remove-Item -LiteralPath $destZip -Force }
  Move-FileAny $zip $destZip
  $zipMB = '{0:N1}' -f ((Get-Item -LiteralPath $destZip).Length / 1MB)
  Write-Output "VERSION=$Version"
  Write-Output "ZIP=$destZip"
  Write-Output "ZIP_MB=$zipMB"
  Write-Output "ZIP_SHA256=$((Get-FileHash -LiteralPath $destZip -Algorithm SHA256).Hash)"
  return
}
# 固定目录只替换本脚本管理的发行文件，不清理未知文件。
Confirm-ReleaseIdle
if (Test-Path -LiteralPath $live) {
  if (((Get-Item -LiteralPath $live).Attributes -band [IO.FileAttributes]::ReparsePoint) -or
      (Get-ChildItem -LiteralPath $live -Recurse -Force -Attributes ReparsePoint)) { throw '原目录包含链接' }
  $manifest = Join-Path $live 'release-files.json'
  $managed = Get-Content -LiteralPath $manifest -Raw -Encoding UTF8 | ConvertFrom-Json
  foreach ($item in Get-ChildItem -LiteralPath $live -File -Recurse -Force) {
    if ($item.FullName -ne $manifest -and $item.FullName.Substring($live.Length+1) -notin $managed) { throw '发行目录中存在额外文件，请先移出' }
  }
} elseif (Test-Path -LiteralPath $bundle) { throw '固定 ZIP 缺少配套目录，请先核对' }
if (Test-Path -LiteralPath $bundle) {
  if (-not (Test-Path -LiteralPath $bundle -PathType Leaf) -or ((Get-Item -LiteralPath $bundle).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'ZIP 路径异常' }
}
try {
  if (Test-Path -LiteralPath $live) { Move-DirAny $live $old }
  if (Test-Path -LiteralPath $bundle) { Move-FileAny $bundle $oldZip }
  Move-DirAny $out $live
  Move-FileAny $zip $bundle
} catch {
  if (-not (Test-Path -LiteralPath $out) -and (Test-Path -LiteralPath $live)) { Move-DirAny $live $out }
  if (Test-Path -LiteralPath $oldZip) { Move-FileAny $oldZip $bundle }
  if (Test-Path -LiteralPath $old) { Move-DirAny $old $live }
  throw
}
# 只留最终版:清掉发行版目录里旧流程遗留的过程/历史目录
foreach ($legacy in Get-ChildItem -LiteralPath $outRoot -Force -Directory |
  Where-Object { $_.Name -match '^(\.build-|\.previous-|\.update-(staged|backup)-|\.muse-update-(staging|backup)-|staging-v)' }) {
  Remove-Item -LiteralPath $legacy.FullName -Recurse -Force
}
$out = $live
$zip = $bundle
$folderMB = '{0:N1}' -f ((Get-ChildItem -LiteralPath $out -Recurse -File | Measure-Object Length -Sum).Sum / 1MB)
$zipMB = '{0:N1}' -f ((Get-Item -LiteralPath $zip).Length / 1MB)
Write-Output "OUT=$out"
Write-Output "ZIP=$zip"
Write-Output "FOLDER_MB=$folderMB"
Write-Output "ZIP_MB=$zipMB"
} finally {
  # 暂存无条件清理(成功/失败都一样),发行版目录只留最终文件夹+ZIP
  if ((Split-Path $stage -Parent) -eq (Resolve-Path -LiteralPath $tempRoot).Path -and
      (Split-Path $stage -Leaf) -match '^muse-platform-build-[a-f0-9]{32}$' -and
      (Test-Path -LiteralPath $stage)) {
    Remove-Item -LiteralPath $stage -Recurse -Force
  }
}

