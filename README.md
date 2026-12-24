# 多 AI 协作平台 · Muse 桌面工作台

一个 Windows 桌面应用（Electron），把多个 Muse 账号放进同一个窗口里管理：每个账号独立的持久登录会话、标签页切换，日常工作直接在原生 Muse 网页里完成，工作台负责多账号会话、身份显示、额度查看和本地密码管理。

## 功能

- **多账号会话**：最多 10 个本地账号位，每个账号独立的浏览器分区（partition），Cookie 与登录态互不干扰；添加账号直达官方登录页。
- **协作中心**：账号卡片网格，显示头像、账号名与额度（对话/图片/视频等用量与重置剩余时间），一键切换。
- **新消息提醒**：账号标签上的未读角标，后台账号有新回复/任务完成时点亮。
- **状态恢复**：记住上次关闭时的标签页、顺序、当前页与窗口位置，重启原样恢复。
- **本地密码箱**：可选保存登录凭据，使用 Electron `safeStorage`（Windows DPAPI，绑定当前 Windows 用户）加密存储在本机，无主密码、无云端同步；也可以只本次登录不保存。
- **隐私与权限**：设置里逐项开关麦克风、摄像头、定位、通知、剪贴板、屏幕共享、MIDI、USB/串口/HID/蓝牙、全屏与指针锁定，默认全部开启，可随时关闭。
- **原生体验**：浏览器式右键菜单（复制/粘贴/图片另存为/复制链接/前进后退刷新）、下载保存对话框、外部链接用系统默认浏览器打开、深浅色主题。

## 数据与隐私

- 所有数据只存在本机 `%LOCALAPPDATA%\MuseCollaborationLab\v1`，不上传任何服务器。
- 仓库里不含任何账号、密码、Cookie 或个人数据；克隆后首次运行是全新空数据。
- 保存的密码经 DPAPI 加密，换电脑/换 Windows 用户无法解密，需要重新登录。

## 运行（源码版）

环境：Windows 10/11，Node.js（建议 LTS）。

```powershell
cd desktop
npm install
```

然后双击项目根目录的 `打开协作工作台.cmd` 启动。

自检（隔离数据，不碰真实登录环境）：

```powershell
.\打开协作工作台.cmd --self-check
```

## 打包免安装版

```powershell
.\打包发行版.ps1
```

产物在 `发行版\` 下：Electron 本体 + `resources\app` 源码，解压即用，无需安装。发行版与源码版共用同一数据目录，同一台电脑上登录态互通；拷到另一台电脑是全新数据。

## 目录结构

| 路径 | 说明 |
|---|---|
| `desktop/workbench.cjs` | Electron 主进程：窗口、标签、IPC、下载、右键菜单 |
| `desktop/sessions.cjs` | 账号会话分区、权限处理、UA 统一 |
| `desktop/accounts.cjs` / `quota.cjs` / `reader.cjs` / `observe.cjs` | 账号模型、额度读取、页面状态观察 |
| `desktop/vault.cjs` / `signin.cjs` | 本地密码箱（DPAPI）、登录表单填写 |
| `desktop/workspace.html` / `workspace.js` / `workspace.css` | 协作中心界面 |
| `desktop/settings.js` | 设置与隐私权限开关 |
| `desktop/test-core.cjs` / `test-workbench.cjs` | 自检测试 |

## 说明

- 本项目是个人使用的桌面壳，账号登录走 Muse 官方页面，不绕过验证码、二次验证或官方限制。
- 与 Meta / Muse 官方无关。
