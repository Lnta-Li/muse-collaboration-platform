# 独立中继服务（collab-relay）

多AI协作平台的浏览器操控通道：控制端（例如你自己的 AI 助手）经中继把命令发给
正在运行的桌面应用，应用在内建浏览器里执行并回传结果。中继与应用互相独立，
不依赖任何第三方桥接服务；随仓库提供，自行部署、自行保管令牌。

```
控制端 ──POST /command（浏览器控制令牌）──▶ 中继 ──长轮询下发──▶ 桌面应用（服务器令牌）

每台设备使用专属**服务器令牌**连接中继，服务器按令牌识别设备，无需设备标识。
**浏览器控制令牌**是 Muse 向内建浏览器发送指令的授权令牌，按「设备 + 范围」隔离，每台设备内分两种范围：

- **管理员令牌**：可操作本设备全部成员身份。部署时生成的浏览器控制令牌是管理员
  设备的管理员令牌；其他设备在各自应用设置中生成。
- **成员令牌**：每位成员一枚，只能操作自身身份的内建浏览器。命令指定其他
  `member` 时中继直接返回 403；不指定 `member` 时自动落到该成员；`tabs` /
  `state` 只见自己身份的标签。成员令牌在应用设置中生成，不需要手动部署。
- **设备隔离**：两台设备上同名的成员互不覆盖；浏览器控制令牌只能操作其所属
  设备的电脑，命令指定其他 `deviceId` 直接 403，不指定则自动落到
  令牌所属设备（正常不用填 `deviceId`）。
控制端 ◀────────── 执行结果 ──────── 中继 ◀─POST /device/result─ 桌面应用
```

## 需要什么

- 一台能被控制端和桌面应用都访问到的服务器（云服务器、NAS、家里的小主机均可）。
- Node.js 18 或更高版本（中继零依赖，不需要 `npm install`）。
- 公网部署时强烈建议放在 HTTPS 反向代理（Caddy / Nginx）之后；中继本身只监听
  本机回环地址，由反向代理对外提供 HTTPS。

## 部署

1. 创建两个不同的令牌（服务器令牌供桌面应用连接中继，管理员浏览器控制令牌供控制端使用）：

   ```bash
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"  # 运行两次
   ```

2. 计算令牌的 SHA-256（服务端只存哈希，令牌本体不落服务器）：

   ```bash
   node -e "console.log(require('crypto').createHash('sha256').update(process.argv[1]).digest('hex'))" <令牌>
   ```

3. 设置环境变量并启动：

   ```bash
   RELAY_HOST=127.0.0.1 RELAY_PORT=18767 \
   RELAY_DEVICE_TOKEN_SHA256=<服务器令牌哈希> \
   RELAY_CONTROLLER_TOKEN_SHA256=<浏览器控制令牌哈希> \
   node server.cjs
   ```

   也可以直接用明文 `RELAY_DEVICE_TOKEN` / `RELAY_CONTROLLER_TOKEN`，但不推荐。

4. 反向代理示例（Caddy）：

   ```
   relay.example.com {
       reverse_proxy 127.0.0.1:18767
   }
   ```

   挂在已有域名子路径下也可以（注意去掉路径前缀再转发）：

   ```
   example.com {
       handle_path /collab-relay/* {
           reverse_proxy 127.0.0.1:18767
       }
   }
   ```

5. 让它常驻：Linux 用 systemd，Windows 用计划任务（开机自启、失败自动重启）。
   中继只占用一个端口，队列在内存中，重启后应用会自动重连。

## 在应用里配置

打开多AI协作平台 → 设置 →「浏览器操控（中继服务器）」：

- 服务器地址：反向代理后的完整地址，如 `https://relay.example.com`
  或 `https://example.com/collab-relay`。
- 服务器令牌：部署时创建的服务器令牌。仅保存在本机并经系统加密存储，不上传。
- 保存后点「测试连接」确认连通。未配置时该功能关闭，应用照常使用、不报错。

### 其他设备接入（服务器令牌的创建与撤销）

部署时创建的服务器令牌为管理员设备的令牌，也是唯一可管理其他服务器令牌的令牌。
管理员在应用中打开 设置 →「浏览器操控」→「服务器令牌」：

- **创建新令牌**：点击按钮并确认后，完整配置（服务器地址 + 新服务器令牌）
  自动复制到剪贴板，供其他设备填写至其应用「浏览器操控」设置中；该设备
  连接后在各自应用中生成浏览器控制令牌。令牌仅在创建时显示一次，服务器仅
  存哈希。
- **撤销令牌**：列表仅显示掩码、创建时间与在线状态；点击「撤销」后，使用
  该令牌的设备立即断开，其全部浏览器控制令牌一并失效。管理员设备的令牌
  不可撤销，其他设备的令牌也无权创建或撤销其他令牌。
- 升级已有中继：用新 `relay/server.cjs` 覆盖服务器旧文件、保留
  `relay-tokens.json` 并重启进程即可。现有服务器令牌成为管理员设备的令牌，
  现有浏览器控制令牌归属该设备，设备上无需重新填写任何配置。

### 浏览器控制令牌（复制与重置）

同一设置页的「浏览器控制令牌」分组中：

- **管理员令牌**：若本机已有控制端配置文件 `~/.collab-relay/controller.json`
  （含 `url` / `token`）且地址与上面配置一致，应用首次启动会自动
  导入，掩码显示；点「复制」经二次确认后复制到剪贴板。
- **成员令牌**：每个成员一行，点「生成」即为该成员生成专属令牌，点「复制」
  复制。将「成员安装配置指令」（在设置页按成员复制）发送给对应成员 Muse，浏览器控制令牌则
  通过安全连接器录入，不要在聊天中明文发送。
- **重置**：点击任意一枚令牌的「重置」并确认，应用生成新令牌，并仅将新令牌的
  SHA-256 哈希同步至中继服务器（`POST /device/rotate-token`，以服务器令牌鉴权），
  旧令牌立即失效，已配置的 Muse 需重新录入。重置成员令牌只影响该成员；
  重置管理员令牌会同步回写本机 `controller.json`，已有通道不断。
- 令牌本体只保存在应用本机加密配置里；服务器只存哈希，落在中继目录的
  `relay-tokens.json`（可用环境变量 `RELAY_TOKENS_FILE` 改路径），重启不丢。
  请勿把该文件或任何令牌提交到仓库。

## 控制端调用

```bash
RELAY_URL=https://relay.example.com RELAY_TOKEN=<浏览器控制令牌> \
  node controller.cjs '{"member":"MAIN","action":"state"}'
```

或把配置放进本地文件（不要提交到仓库）：

```bash
node controller.cjs --config relay-controller.json '{"member":"MAIN","action":"tabs"}'
```

命令格式与应用内建自动化接口一致，常用动作：`help` / `open` / `newTab` / `goto` /
`tabs` / `activateTab` / `closeTab` / `click` / `coordinateClick` / `fill` / `type` /
`keyboard` / `scroll` / `state` / `upload` / `screenshot` / `stopBeforePublish`。可用 `tabId` 或「身份 + URL」定位具体标签；
只给 `member` 时落到该身份最近的标签（旧调用兼容）。

安全规则在应用侧执行，与通道无关：文件上传限账号白名单文件夹；`publish`
动作默认拦截、停在发布前等本人确认；每次操作写入本机操作日志。

## 接口一览

| 接口 | 鉴权 | 说明 |
| --- | --- | --- |
| `GET /health` | 无 | 存活与设备在线状态（不含敏感信息） |
| `POST /command` | 浏览器控制令牌 | 下发命令并等待结果（默认 60 秒超时）；成员令牌越界返回 403 |
| `GET /device/status?device=<id>` | 浏览器控制令牌 | 查询设备在线状态与令牌范围 |
| `POST /device/rotate-token` | 服务器令牌 | 应用同步新浏览器控制令牌哈希（`{scope, member?, tokenHash}`） |
| `GET /device/token-scopes` | 服务器令牌 | 查询已配置的令牌范围（不含哈希） |
| `POST /device/hello` | 服务器令牌 | 应用测试连接 |
| `GET /device/poll?device=<id>` | 服务器令牌 | 应用长轮询取命令 |
| `POST /device/result` | 服务器令牌 | 应用回传执行结果（只能回本设备命令） |
| `GET /internal/admin/tokens` | 内部后台凭据 | 列出服务器令牌（掩码/备注/创建时间/在线状态），仅服务器本机直连 |
| `POST /internal/admin/tokens` | 内部后台凭据 | 创建新服务器令牌（可带 `label` 备注，仅返回一次），仅服务器本机直连 |
| `POST /internal/admin/tokens/<id>/label` | 内部后台凭据 | 修改服务器令牌备注，仅服务器本机直连 |
| `POST /internal/admin/tokens/<id>/revoke` | 内部后台凭据 | 撤销服务器令牌（对应设备立即断开），仅服务器本机直连 |

令牌通过请求头 `x-relay-token` 或 `Authorization: Bearer <令牌>` 传递。服务器令牌的创建/撤销/备注只走内部管理接口（独立后台凭据 `RELAY_INTERNAL_ADMIN_TOKEN_SHA256`，请求头 `x-internal-admin-token`，仅本机直连且无转发头，公开 `/device/admin/tokens` 已关闭），由 tools 管理员后台在服务器侧调用。

成员令牌调用示例（`member` 填写自身编号或不填，填写其他成员编号将被 403 拒绝；
不用填 `deviceId`，令牌自动落到所属设备）：

```bash
RELAY_URL=https://relay.example.com RELAY_TOKEN=<成员B的令牌> \
  node controller.cjs '{"member":"B","action":"tabs"}'
```

## Agent 接口契约（与实现同步，`{"action":"help"}` 可取机器可读版）

- **坐标系**：唯一主坐标系为视口 CSS 像素（原点=当前标签视口左上角）。
  `state` 返回 `viewport{width,height,devicePixelRatio,scrollX,scrollY}` 与
  `screenshotScale`；截图像素 = CSS 像素 × `screenshotScale`（以 `screenshot`
  返回为准）。`coordinateClick` 默认视口坐标，也可传
  `coordinateSpace:"screenshot"|"page"|"normalized"` 显式换算。
- **scroll**：`{deltaX,deltaY}` 增量 / `{direction:"down",amount:600}` /
  `{direction:"down",pages:1}` / `{x,y}` 绝对位置 /
  `{selector:".feed",deltaY:800}` 或 `{text:"评论区",deltaY:400}` 只滚目标容器；
  `behavior:"auto"|"smooth"|"instant"`。direction 与 delta/绝对坐标不能混传，
  amount/pages 必须配合 direction 且二选一；参数冲突/错误返回
  `code:"invalid_params"` 并附正确格式示例。整页与容器滚动都分帧小步执行，
  不对虚拟列表一次性大增量触发整页重排；返回 `scroll.moved/atBoundary` 与
  before/after 位置，指定容器找不到报 `not_found`，绝不回退滚整页。
- **click**：`{text|selector, exact?, preview?, index?, allowAmbiguous?}`。
  `exact:true` 只认全等；`preview:true`（或 `dryRun`）只返回命中与候选不点击；
  多候选分数接近时报 `ambiguous_match` 并给候选列表，不默默点错。
  `locate/state/click/fill/type` 穿透 open shadow DOM（含嵌套、slot 分发）；
  closed shadow 够不到时报错提示用 `coordinateClick` 兜底。非法 selector
  返回 `code:"invalid_selector"`（含 `layer/stage`），不吞成 `not_found`。
- **评论发送键**：无文字图标发送按钮用
  `{action:"click", intent:"submit", nearText?:"<输入框占位>", nearSelector?,
  allowSend:true, confirmSend:true}`——在输入框同容器内按
  aria/title/type=submit/图标/位置推断提交按钮，候选带 `inferred` 推断依据，
  歧义仍报 `ambiguous_match`；发送/发布默认拦截，明确授权才传
  `allowSend:true`。返回 `sendConfirmation{confirmed,signals}`（输入框清空/
  按钮回 disabled/toast/评论文字出现等信号）；`confirmed:false` 时禁止盲目
  重试（防重复评论），先 `state` 核对；`requireConfirm:true` 时未确认返回
  `code:"send_unconfirmed"`。`nearText`/`nearSelector` 指向尚未激活的
  点击激活型占位区时返回 `code:"input_not_activated"`、不匹配返回
  `code:"anchor_not_found"`，绝不静默回退到搜索框等其他输入框；先
  `type`/`click` 占位区激活编辑器再重试提交，发送仍需 `allowSend:true`。
- **state**：结构化提取失败自动降级纯文本兜底（`degraded:true` + `errors`），
  单项失败不让整个 state 失败。`inputs` 含点击激活型懒挂载占位区
  （`activatable:true`、`activation:"click"`、`placeholder`、`rect`），
  未点击时只是普通占位 div 的评论框也能被发现。
- **fill/type**：`value` 为输入内容（无 selector 时 `text` 是定位文字）；
  占位文本不算内容，不会误删首字；`type` 追加到末尾，`fill` 清空后输入；
  `preview:true` 只返回命中不真实输入；`mode:"paste"` 走真实粘贴
  （剪贴板有非文本内容时拒绝，避免销毁用户剪贴板）。返回最终 `value`、
  `placeholder` 与 `typed` 供校验。`text` 可为占位文字：命中点击激活型
  占位区时自动先点击激活、等编辑器挂载再输入校验（返回
  `activated/activation`），`preview:true` 只返回将激活的占位区
  （`willActivate:true`）不真点不真输入，编辑器未挂载报
  `code:"editor_not_mounted"`。占位覆盖层/兄弟/`aria-labelledby` 已关联
  到编辑器 `placeholder`（`placeholderSource` 说明来源），激活后仍可按
  占位文字定位；`tabindex="-1"` 的语义编辑元素不丢弃，零高但有可见
  占位/容器的编辑器仍算可见。
- **open/newTab**：新标签默认激活（`activate:false` 可关）并返回
  `tabId/active`；标签数达 `maxTabs`（默认 30）报错不堆积，
  `reuse:true` 复用最旧非活动标签。Agent 默认不抢焦点、不取消用户最小化；
  显式 `present:"foreground"` 才把窗口可靠拉到前台。
- **screenshot**：直接返回 `image.dataUrl`（只一份，同时保留 `file`/`path`
  兼容旧调用），可传 `format:"png"|"jpeg"`、`quality`、`maxWidth`、
  `clip{x,y,width,height}`、`includeImage:false`。过大自动转 JPEG 并在
  `convertedFrom/originalBytes` 说明；`screenshotScale` 为实际倍率，
  截图坐标点击必须显式传它。默认预算 30 秒；全屏 capture 挂起时自动降级
  为区域 JPEG 重试（返回 `degraded/attempts/captureMs/encodeMs`），
  不干等中继 60 秒；`captureTimeoutMs` 可调单次捕获超时。
- **静音（创建默认 + 用户主权）**：Agent 新建浏览器窗口/标签（及页面弹窗
  新标签）时默认静音，导航/加载前即生效；创建之后是否静音完全由用户在
  菜单手动决定，Agent 的后续操作、会话起止、模式切换、接管/恢复、复用
  已有窗口/标签绝不改变音量。静音是标签级状态，同窗口新标签默认静音
  不影响其他标签的用户决定。操作返回、`state` 与 `tabs` 的 `muted`
  为当前标签实际状态。
- **悬浮模式缩放**：悬浮小窗外框固定 16:9（默认 520×293，最小
  400×225，拖拽宽高始终等比）；页面按基准宽 1024 排版再等比缩小
  （`zoomFactor = 网页内容宽/1024`，默认约 0.5），`state` 视口宽
  ≈1024、坐标仍为视口 CSS 像素，文字/坐标点击与 scroll 自动适配；
  截图为小窗物理像素，坐标换算以返回的 `screenshotScale` 为准。截图图片默认压到 700KB 内回传（旧中继回传上限 1MB 下全屏图也能回；中继重启到新版后可传 `maxBytes` 放宽），回传仍被拒时桌面端自动剥离 dataUrl 重试并返回 `imageOmitted:true` 与落盘 `path`，不再干等 device timeout。
  切回前台逐标签恢复原 zoom（frontZoom 为每标签持久偏好，导航/切标签/restore 后按当前模式幂等重申，防 Chromium origin zoom 记忆串扰；`state` 的 `zoomFactor` 为实际值），悬浮内缩放快捷键不生效。悬浮模式没有
  接管入口，要操作页面先恢复正常窗口。模式切换在用户最小化或 Agent
  操作进行中时延后应用。
- **超时分层**：操作级默认 45 秒（open/newTab/goto 50 秒，可传
  `timeoutMs`≤55 秒）< 中继级默认 60 秒（`timeoutSec`）< 控制端（中继+5 秒）。
  两者同传时操作预算自动压到中继之下，冲突组合在中继提前报错。超时错误含
  `layer/stage/elapsedMs/retryable`；已下发命令超时标 `mayHaveExecuted:true`
  且不可盲目重试写操作。所有错误统一含 `code/layer/stage/retryable`。
