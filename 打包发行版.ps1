# 多AI协作平台 免安装发行版打包脚本
# 用法: powershell -NoProfile -ExecutionPolicy Bypass -File 打包发行版.ps1 [-Version V1.7.14]
param([ValidatePattern('^V[0-9]+\.[0-9]+(?:\.[0-9]+)?$')][string]$Version = 'V1.7.14')
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$desktop = Join-Path $root 'desktop'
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
Confirm-ReleaseIdle
$stage = Join-Path $outRoot ('.build-' + [guid]::NewGuid().ToString('N'))
$out = Join-Path $stage $name
$zip = "$out.zip"
$old = Join-Path $stage 'previous'
$oldZip = "$old.zip"
New-Item -ItemType Directory -Path $out -Force | Out-Null
$stage = (Resolve-Path -LiteralPath $stage).Path
if ((Split-Path $stage -Parent) -ne $outRoot) { throw '临时路径异常' }
$keep = $false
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
  'workbench.cjs','app-settings.cjs','updater.cjs','accounts.cjs','quota.cjs','reader.cjs','schedule.cjs',
  'sessions.cjs','alerts.cjs','downloads.cjs','portrait-preload.cjs','menu.cjs','menu-preload.cjs','menu.html','signin.cjs','automation.cjs','automation-cli.cjs','automation-core.cjs','window-policy.cjs','vault.cjs','observe.cjs','preload.cjs',
  'workspace.html','workspace.css','workspace.js','settings.js','browser.html','browser.css','browser.js','browser-preload.cjs','browser-store.cjs','relay-client.cjs','panel.html','panel.js','panel-preload.cjs'
)
foreach ($f in $files) {
  $src = Join-Path $desktop $f
  if (-not (Test-Path $src)) { throw "缺运行必需文件: $src" }
  Copy-Item -LiteralPath $src -Destination $app -Force
}
Copy-Item -LiteralPath (Join-Path $desktop 'assets') -Destination $app -Recurse -Force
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

4. 内建浏览器为多标签（每标签绑定成员身份，标签显示备注名与颜色）；地址栏合并网址/百度搜索，历史（Ctrl+H）、收藏、下载（Ctrl+J）在顶栏右侧，三横杠菜单含缩放/查找/系统浏览器打开/清除数据。协作中心 → 设置 → 下载与保存位置 可选默认目录或每次询问。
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
$keep = $true
try {
  if (Test-Path -LiteralPath $live) { [IO.Directory]::Move($live,$old) }
  if (Test-Path -LiteralPath $bundle) { [IO.File]::Move($bundle,$oldZip) }
  [IO.Directory]::Move($out,$live)
  [IO.File]::Move($zip,$bundle)
} catch {
  if (-not (Test-Path -LiteralPath $out)) { [IO.Directory]::Move($live,$out) }
  if (Test-Path -LiteralPath $oldZip) { [IO.File]::Move($oldZip,$bundle) }
  if (Test-Path -LiteralPath $old) { [IO.Directory]::Move($old,$live) }
  $keep = $false
  throw
}
$keep = $false
$out = $live
$zip = $bundle
$folderMB = '{0:N1}' -f ((Get-ChildItem -LiteralPath $out -Recurse -File | Measure-Object Length -Sum).Sum / 1MB)
$zipMB = '{0:N1}' -f ((Get-Item -LiteralPath $zip).Length / 1MB)
Write-Output "OUT=$out"
Write-Output "ZIP=$zip"
Write-Output "FOLDER_MB=$folderMB"
Write-Output "ZIP_MB=$zipMB"
} finally {
  if (-not $keep -and (Split-Path $stage -Parent) -eq $outRoot -and (Split-Path $stage -Leaf) -match '^\.build-[a-f0-9]{32}$') {
    Remove-Item -LiteralPath $stage -Recurse -Force
  }
}

