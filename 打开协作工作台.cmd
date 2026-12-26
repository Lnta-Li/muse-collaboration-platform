@echo off
cd /d "%~dp0desktop"
if "%~1"=="--self-check" goto test
chcp 65001 >nul
powershell.exe -NoProfile -Command "if(Get-Process '多AI协作平台' -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq (Join-Path $PWD 'node_modules\electron\dist\多AI协作平台.exe') -and $_.MainWindowTitle -like '协作验证*' }){exit 2}"
if errorlevel 1 (
  echo 请先保存草稿并关闭旧版双账号验证窗口，再重新打开工作台。无需退出账号。
  pause
  exit /b 2
)
set "APP=node_modules\electron\dist\多AI协作平台.exe"
if not exist "%APP%" set "APP=node_modules\electron\dist\electron.exe"
start "" "%APP%" "%~dp0desktop\workbench.cjs"
exit /b 0
:test
if not defined NODE_PATH set "NODE_PATH=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\node_modules"
node test-core.cjs
if errorlevel 1 exit /b 1
node test-workbench.cjs
if errorlevel 1 exit /b 1
node browser-test.cjs
exit /b %errorlevel%
