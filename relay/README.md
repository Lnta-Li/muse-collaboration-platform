# 独立中继服务（collab-relay）

多AI协作平台的浏览器操控通道：控制端（例如你自己的 AI 助手）经中继把命令发给
正在运行的桌面应用，应用在内建浏览器里执行并回传结果。中继与应用互相独立，
不依赖任何第三方桥接服务；随仓库提供，自行部署、自行保管令牌。

```
控制端 ──POST /command（浏览器控制凭据）──> 中继 ──长轮询下发──> 桌面应用（服务器令牌）
控制端 <────────── 执行结果 ──────── 中继 <──POST /device/result─ 桌面应用
```

每台设备使用专属**服务器令牌**连接中继，服务器按令牌识别设备，无需设备标识。
**浏览器控制不区分账户、不按成员发令牌**：每台设备一枚内部控制凭据，由应用
自动准备（供本机 controller 与旧安装兼容）。安装口令不携带任何长期凭据：
用户在应用设置「浏览器操控 → 浏览器控制」里复制一条**安装口令**（内含
中继地址 + 一次性配对码 + 安装说明），粘贴到 Muse 对话框发送，Muse
兑换配对码后由中继签发该次安装专属的控制凭据即可安装使用（相当于内置
技能，安装或不安装由用户选择），不需要选择成员，也不需要另外生成或
录入令牌。

- **旧版令牌兼容**：此前已发放的管理员令牌与成员令牌全部继续有效，统一
  映射为同一控制范围（可操作本设备各成员身份）；旧成员令牌仅保留缺省成员
  身份，命令不填 `member` 时仍落到原成员，填其他 `member` 不再 403。
- **设备隔离**：两台设备上同名的成员互不覆盖；控制凭据只能操作其所属
  设备的电脑，命令指定其他 `deviceId` 直接 403，不指定则自动落到
  凭据所属设备（正常不用填 `deviceId`）。

## 需要什么

- 一台能被控制端和桌面应用都访问到的服务器（云服务器、NAS、家里的小主机均可）。
- Node.js 18 或更高版本（中继零依赖，不需要 `npm install`）。
- 公网部署时强烈建议放在 HTTPS 反向代理（Caddy / Nginx）之后；中继本身只监听
  本机回环地址，由反向代理对外提供 HTTPS。

## 部署

1. 创建两个不同的令牌（服务器令牌供桌面应用连接中继，浏览器控制凭据供控制端使用；管理员设备的控制凭据也可由应用自动准备后覆盖）：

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
   RELAY_CONTROLLER_TOKEN_SHA256=<浏览器控制凭据哈希> \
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

部署时创建的服务器令牌为管理员设备的令牌。其他设备服务器令牌的创建、撤销
与备注只走服务器内部管理接口（`/internal/admin/tokens`，独立后台凭据 +
本机直连 + 无转发头，公开接口已关闭），由 tools 管理员后台在服务器侧调用，
应用内不提供令牌管理界面。撤销后该设备立即断开，其控制凭据一并失效；
管理员设备的令牌不可撤销。升级已有中继：用新 `relay/server.cjs` 覆盖
服务器旧文件、保留 `relay-tokens.json` 并重启进程即可。现有服务器令牌成为
管理员设备的令牌，现有控制凭据归属该设备，设备上无需重新填写任何配置。

### 浏览器控制技能安装（一条安装口令）

同一设置页的「浏览器控制」分组只有一条「浏览器控制技能安装」：

- 点右侧「复制安装口令」，应用以服务器令牌向中继申请一枚**一次性配对码**
  （`POST /device/pairing-code`，绑定本设备、10 分钟有效、只能兑换一次；
  再次复制会使上一枚未兑换的配对码失效），把中继地址 + 配对码 + 连接器/
  技能安装说明拼成口令写入剪贴板，界面底部会提示去 Muse 对话框粘贴。
  把口令粘贴到 Muse 对话框发送，Muse 先 `POST /pairing/redeem`
  （请求体 `{"code":"配对码"}`，无鉴权头）兑换，中继立即使配对码失效并
  签发该次安装专属的控制凭据（明文只出现在兑换响应里，Muse 存入安全
  连接器存储、不在聊天回显），随后按口令说明完成安装，之后直接使用。
  不需要选择成员，也不需要另外生成或录入令牌；不想安装时不用复制，
  不影响其他功能。配对码过期/已使用时回应用重新复制一条新口令即可。
- 口令内**不含**长期控制凭据、服务器令牌或设备令牌；配对码本身也请勿
  转发给他人（有效期内谁拿到谁就能兑换）。中继版本过旧、不支持配对码
  接口时，应用会明确报错并拒绝生成口令，绝不回退为含长期凭据明文的
  旧口令——升级中继（覆盖 `relay/server.cjs`、保留 `relay-tokens.json`、
  重启进程）后再复制即可。
- 兑换接口按来源 IP（默认每分钟 10 次）与全局（默认每分钟 60 次）限流，
  错误/已用配对码返回 `401 pairing_invalid`，过期返回
  `410 pairing_expired`，超限返回 `429 pairing_rate_limited`。
  可选环境变量 `RELAY_PAIRING_TTL_MS`（默认 600000，上限即 10 分钟）、
  `RELAY_PAIRING_REDEEM_LIMIT_PER_MIN`、
  `RELAY_PAIRING_REDEEM_GLOBAL_LIMIT_PER_MIN` 可调，一般不用设置。
- 内部控制凭据仍由应用自动准备：已有凭据（含旧版全部成员令牌、本机
  `~/.collab-relay/controller.json` 导入的那枚）直接复用，已安装的 Muse
  无需重装；没有时应用生成新凭据并仅将 SHA-256 哈希同步至中继服务器
  （`POST /device/rotate-token`，以服务器令牌鉴权），同时回写本机
  `controller.json`，已有通道不断。该凭据不再进入安装口令。
- 服务器只存哈希：配对码哈希只在内存中（重启后未兑换的配对码失效，
  重新复制即可）；兑换签发的安装凭据哈希落在中继目录的
  `relay-tokens.json` 设备记录 `control.installs` 里（可用环境变量
  `RELAY_TOKENS_FILE` 改路径），重启不丢，撤销该设备服务器令牌时一并
  失效。部署/升级时务必保留原 `relay-tokens.json`，不要覆盖或删除；
  回退到旧版 `server.cjs` 会丢弃 `control.installs`（配对安装的凭据
  失效，旧管理员/成员令牌不受影响）。请勿把该文件或任何凭据提交到仓库。

## 控制端调用

```bash
RELAY_URL=https://relay.example.com RELAY_TOKEN=<浏览器控制凭据> \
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

安全规则在应用侧执行，与通道无关：文件上传限 AI可访问文件白名单文件夹；`publish`
动作默认拦截、停在发布前等本人确认；每次操作写入本机操作日志。

## 接口一览

| 接口 | 鉴权 | 说明 |
| --- | --- | --- |
| `GET /health` | 无 | 存活与设备在线状态（不含敏感信息） |
| `POST /command` | 浏览器控制凭据 | 下发命令并等待结果（默认 60 秒超时）；不区分账户，旧成员令牌不填 `member` 时落到原成员 |
| `GET /device/status?device=<id>` | 浏览器控制凭据 | 查询设备在线状态与控制范围 |
| `POST /device/pairing-code` | 服务器令牌 | 申请一次性配对码（绑定本设备，10 分钟有效、单次使用，新码使旧码失效） |
| `POST /pairing/redeem` | 配对码（请求体 `{code}`） | 兑换配对码，签发 per-install 控制凭据（明文仅此响应一次）；错误/已用 401、过期 410、限流 429 |
| `POST /device/rotate-token` | 服务器令牌 | 应用同步控制凭据哈希（`{scope:"control"|"admin"|"member", member?, tokenHash}`，旧版 scope 兼容） |
| `GET /device/token-scopes` | 服务器令牌 | 查询已配置的令牌范围（不含哈希） |
| `POST /device/hello` | 服务器令牌 | 应用测试连接 |
| `GET /device/poll?device=<id>` | 服务器令牌 | 应用长轮询取命令 |
| `POST /device/result` | 服务器令牌 | 应用回传执行结果（只能回本设备命令） |
| `GET /internal/admin/tokens` | 内部后台凭据 | 列出服务器令牌（掩码/备注/创建时间/在线状态），仅服务器本机直连 |
| `POST /internal/admin/tokens` | 内部后台凭据 | 创建新服务器令牌（可带 `label` 备注，仅返回一次），仅服务器本机直连 |
| `POST /internal/admin/tokens/<id>/label` | 内部后台凭据 | 修改服务器令牌备注，仅服务器本机直连 |
| `POST /internal/admin/tokens/<id>/revoke` | 内部后台凭据 | 撤销服务器令牌（对应设备立即断开），仅服务器本机直连 |

令牌通过请求头 `x-relay-token` 或 `Authorization: Bearer <令牌>` 传递。服务器令牌的创建/撤销/备注只走内部管理接口（独立后台凭据 `RELAY_INTERNAL_ADMIN_TOKEN_SHA256`，请求头 `x-internal-admin-token`，仅本机直连且无转发头，公开 `/device/admin/tokens` 已关闭），由 tools 管理员后台在服务器侧调用。

旧版成员令牌调用示例（继续有效；`member` 可填任意成员编号，不填时落到该
令牌原成员；不用填 `deviceId`，凭据自动落到所属设备）：

```bash
RELAY_URL=https://relay.example.com RELAY_TOKEN=<旧版成员B的令牌> \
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
