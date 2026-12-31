@echo off
set LOCALAPPDATA=C:\Users\01\AppData\Local\MuseCollaborationLab\dev-gpt-gemini
cd /d %~dp0desktop
start "" node_modules\electron\dist\electron.exe workbench.cjs
