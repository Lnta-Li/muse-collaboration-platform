# 独立中继服务（collab-relay）

多AI协作平台的浏览器操控通道：控制端（例如你自己的 AI 助手）经中继把命令发给
正在运行的桌面应用，应用在内建浏览器里执行并回传结果。中继与应用互相独立，
不依赖任何第三方桥接服务；随仓库提供，自行部署、自行保管令牌。

```
控制端 ──POST /command（控制令牌）──▶ 中继 ──长轮询下发──▶ 桌面应用（设备令牌）

控制令牌分两种范围：

- **管理员令牌**：可操作全部成员身份。部署时生成的控制令牌就是管理员令牌。
- **成员令牌**：每个成员一把，只能操作自己身份的内建浏览器。命令指定其他
  `member` 时中继直接返回 403；不指定 `member` 时自动落到该成员；`tabs` /
  `state` 只见自己身份的标签。成员令牌在应用设置里生成，不需要手动部署。
控制端 ◀────────── 执行结果 ──────── 中继 ◀─POST /device/result─ 桌面应用
```

## 需要什么

- 一台能被控制端和桌面应用都访问到的服务器（云服务器、NAS、家里的小主机均可）。
- Node.js 18 或更高版本（中继零依赖，不需要 `npm install`）。
- 公网部署时强烈建议放在 HTTPS 反向代理（Caddy / Nginx）之后；中继本身只监听
  本机回环地址，由反向代理对外提供 HTTPS。

## 部署

1. 生成两把不同的令牌（设备令牌给桌面应用，管理员控制令牌给控制端）：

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
   RELAY_DEVICE_TOKEN_SHA256=<设备令牌哈希> \
   RELAY_CONTROLLER_TOKEN_SHA256=<控制令牌哈希> \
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
- 设备名称/ID：多台电脑共用一个中继时用它区分，如 `designer01`、`laptop`。
- 设备令牌：上面生成的设备令牌。只保存在本机、经系统加密存储，不上传。
- 保存后点「测试连接」确认连通。未配置时该功能关闭，应用照常使用、不报错。

### 控制令牌（复制与重置）

同一设置页的「控制令牌」分组里：

- **管理员令牌**：若本机已有控制端配置文件 `~/.collab-relay/controller.json`
  （含 `url` / `token` / `deviceId`）且地址与上面配置一致，应用首次启动会自动
  导入，掩码显示；点「复制」经二次确认后复制到剪贴板。
- **成员令牌**：每个成员一行，点「生成」即为该成员生成专属令牌，点「复制」
  复制。把口令（设置页「配置口令」按成员复制）发给对应成员 Muse，令牌则
  通过安全连接器录入，不要写在聊天明文里。
- **重置**：点任意一把令牌的「重置」并确认，应用生成新令牌、只把新令牌的
  SHA-256 哈希同步到中继服务器（`POST /device/rotate-token`，设备令牌鉴权），
  旧令牌立即失效，已配置的 Muse 需重新录入。重置成员令牌只影响该成员；
  重置管理员令牌会同步回写本机 `controller.json`，已有通道不断。
- 令牌本体只保存在应用本机加密配置里；服务器只存哈希，落在中继目录的
  `relay-tokens.json`（可用环境变量 `RELAY_TOKENS_FILE` 改路径），重启不丢。
  请勿把该文件或任何令牌提交到仓库。

## 控制端调用

```bash
RELAY_URL=https://relay.example.com RELAY_TOKEN=<控制令牌> RELAY_DEVICE=designer01 \
  node controller.cjs '{"member":"MAIN","action":"state"}'
```

或把配置放进本地文件（不要提交到仓库）：

```bash
node controller.cjs --config relay-controller.json '{"member":"MAIN","action":"tabs"}'
```

命令格式与应用内建自动化接口一致，常用动作：`open` / `newTab` / `goto` /
`tabs` / `activateTab` / `closeTab` / `click` / `fill` / `state` / `upload` /
`screenshot` / `stopBeforePublish`。可用 `tabId` 或「身份 + URL」定位具体标签；
只给 `member` 时落到该身份最近的标签（旧调用兼容）。

安全规则在应用侧执行，与通道无关：文件上传限账号白名单文件夹；`publish`
动作默认拦截、停在发布前等本人确认；每次操作写入本机操作日志。

## 接口一览

| 接口 | 鉴权 | 说明 |
| --- | --- | --- |
| `GET /health` | 无 | 存活与设备在线状态（不含敏感信息） |
| `POST /command` | 控制令牌 | 下发命令并等待结果（默认 60 秒超时）；成员令牌越界返回 403 |
| `GET /device/status?device=<id>` | 控制令牌 | 查询设备在线状态与令牌范围 |
| `POST /device/rotate-token` | 设备令牌 | 应用同步新控制令牌哈希（`{scope, member?, tokenHash}`） |
| `GET /device/token-scopes` | 设备令牌 | 查询已配置的令牌范围（不含哈希） |
| `POST /device/hello` | 设备令牌 | 应用测试连接 |
| `GET /device/poll?device=<id>` | 设备令牌 | 应用长轮询取命令 |
| `POST /device/result` | 设备令牌 | 应用回传执行结果 |

令牌通过请求头 `x-relay-token` 或 `Authorization: Bearer <令牌>` 传递。

成员令牌调用示例（`member` 填自己编号或不填，填别人会被 403 拒绝）：

```bash
RELAY_URL=https://relay.example.com RELAY_TOKEN=<成员B的令牌> RELAY_DEVICE=designer01 \
  node controller.cjs '{"member":"B","action":"tabs"}'
```
