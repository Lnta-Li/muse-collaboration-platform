# 多AI协作平台 免安装发行版打包脚本
# 用法: powershell -NoProfile -ExecutionPolicy Bypass -File 打包发行版.ps1 [-Version V1.5.0]
param([ValidatePattern('^V[0-9]+\.[0-9]+(?:\.[0-9]+)?$')][string]$Version = 'V1.5.0')
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$desktop = Join-Path $root 'desktop'
$dist = Join-Path $desktop 'node_modules\electron\dist'
$date = Get-Date -Format 'yyyyMMdd'
$name = "多AI协作平台-$Version-$date"
$outRoot = Join-Path $root '发行版'
$out = Join-Path $outRoot $name
$zip = Join-Path $outRoot "$name.zip"

if (-not (Test-Path (Join-Path $dist 'electron.exe'))) { throw "找不到 Electron 本体: $dist" }

# 保留同名旧包，重建时另存
if ((Test-Path -LiteralPath $out) -or (Test-Path -LiteralPath $zip)) {
  $name += '-' + (Get-Date -Format 'HHmmssfff')
  $out = Join-Path $outRoot $name
  $zip = Join-Path $outRoot "$name.zip"
}
New-Item -ItemType Directory -Path $out | Out-Null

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
  'workbench.cjs','accounts.cjs','quota.cjs','reader.cjs','schedule.cjs',
  'sessions.cjs','alerts.cjs','downloads.cjs','portrait-preload.cjs','menu.cjs','menu-preload.cjs','menu.html','signin.cjs','vault.cjs','observe.cjs','preload.cjs',
  'workspace.html','workspace.css','workspace.js','settings.js','browser.html','browser.css','browser.js','browser-preload.cjs'
)
foreach ($f in $files) {
  $src = Join-Path $desktop $f
  if (-not (Test-Path $src)) { throw "缺运行必需文件: $src" }
  Copy-Item -LiteralPath $src -Destination $app -Force
}
Copy-Item -LiteralPath (Join-Path $desktop 'assets') -Destination $app -Recurse -Force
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

4. 协作中心 → 设置 → 下载与保存位置 可选默认目录或每次询问。Ctrl+J 查看下载。
5. 新消息提醒可点击切换成员。已改密码可在安全密码箱确认更新。

说明：
- 账号登录态、额度记录、密码箱保存在本机 %LOCALAPPDATA%\MuseCollaborationLab\v1，不随文件夹迁移，换电脑需重新登录。
- 删除本文件夹即卸载程序；如需连数据一起清，另删上面的数据目录。
- 本发行包不含任何账号/登录/密码数据；但在已用过开发版的同一台电脑上打开，会共用该电脑已有的本地数据目录，所以能看到已有账号。拷到别的电脑是全新环境。
- 开发版与发行版同机只能开一个（单实例），先开的那个在运行，再双击另一个只会把已有窗口带到前台。
"@
[IO.File]::WriteAllText((Join-Path $out '使用说明.txt'), $readme, [Text.UTF8Encoding]::new($false))

# 4. 压缩
Compress-Archive -LiteralPath $out -DestinationPath $zip -CompressionLevel Optimal

$folderMB = '{0:N1}' -f ((Get-ChildItem -LiteralPath $out -Recurse -File | Measure-Object Length -Sum).Sum / 1MB)
$zipMB = '{0:N1}' -f ((Get-Item -LiteralPath $zip).Length / 1MB)
Write-Output "OUT=$out"
Write-Output "ZIP=$zip"
Write-Output "FOLDER_MB=$folderMB"
Write-Output "ZIP_MB=$zipMB"
