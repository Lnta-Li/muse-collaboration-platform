# 多AI协作平台浏览器控制

- 用本技能经中继操作用户电脑上多AI协作平台的内建浏览器。安装不分成员、不用填令牌：首次运行 helper 自动用 pairing.json 里的一次性配对码兑换长期凭据，存 helper 同目录 credential.json（0600），不要回显或发聊天。

- helper 路径：`~/workspace/custom-connectors/custom.collab-browser-control/bin/browser_control.py`，一次发一条 JSON 命令，读完结果再发下一条：

```bash
python3 ~/workspace/custom-connectors/custom.collab-browser-control/bin/browser_control.py '{"member":"MAIN","action":"state"}'
```

## 身份与调用方式

- 每条命令带 `"member":"<member-code>"` 指定要操作的成员身份（每个成员有独立窗口与登录态）。主账号编号固定为 `MAIN`；操作其他成员时用用户给出的编号，不要猜、不要改用其他成员编号，不要填 `deviceId`，凭据已绑定所属设备。

- 不确定参数时先发 `{"action":"help"}` 取机器可读契约，不要凭记忆猜字段。错误结果含 `code/layer/stage/retryable` 与正确格式示例，按示例修正。

- 超时分层为操作级（默认 45 秒，`timeoutMs`）小于中继级（默认 60 秒，`timeoutSec`）小于 helper。结果 `mayHaveExecuted:true` 时写操作不要盲目重试，先用 `state` 或 `tabs` 核对是否已生效。

## 常用动作

- 导航用 `open`、`newTab`、`goto`（带 `url`），默认不抢用户焦点、不取消最小化。只有用户明确要求拉到前台时才传 `present:"foreground"`。

- 看页面先 `state`（结构化文本、输入框、可滚容器、视口与坐标换算），需要看版式再 `screenshot`。整页不滚时先看 `state` 的 `scrollableContainers`，再对内层容器 `scroll`。

- 定位点击用 `click` 的 `text` 或 `selector`，拿不准时先 `preview:true` 看命中与候选。多候选报 `ambiguous_match` 时用 `exact:true`、`index` 或更具体的文字消歧，不要默默点错。

- 输入用 `fill`（清空后输入）或 `type`（末尾追加），`value` 是输入内容。评论框这类点击激活型占位区可直接按占位文字 `type`，系统会先激活编辑器。返回的 `value/typed` 要核对。

- 坐标唯一主坐标系是视口 CSS 像素。按截图点时把 `screenshot` 返回的 `coordinateMapping.howToClick` 参数原样传给 `coordinateClick`，不要拿图片像素当 CSS 像素，也不要自己估缩放倍率。

- 标签管理用 `tabs`、`activateTab`、`closeTab`。能拿到 `tabId` 时用它精确定位，只给 `member` 时落到该身份最近的标签。

- 其他动作还有 `keyboard`、`scroll`、`upload`、`setMode`（悬浮/前台）、`sessionStart`、`sessionEnd`、`stopBeforePublish`。新标签默认静音，创建后音量完全由用户决定，你的后续操作不要改变它。

## 文件白名单

- `upload` 的 `files` 只能是应用「AI可访问文件白名单」文件夹内的路径（对所有成员生效，在应用设置里维护）。

- 报 `file_outside_whitelist` 时停下来，请用户在应用设置里把该文件夹加入白名单，或把文件放进已白名单的文件夹。不要换路径、改名或用其他通道绕过白名单。

## 发送与发布

- 发送、发布类按钮默认拦截（`send_blocked`），`publish` 动作默认不执行。默认停在发送/发布前，把内容给用户确认。

- 只有用户对这一次发送或发布明确授权时才传 `allowSend:true`。无文字的图标发送键用 `{"action":"click","intent":"submit","nearText":"<输入框占位>","allowSend":true,"confirmSend":true}`。

- 发送后看 `sendConfirmation`。`confirmed:false` 时禁止直接重试，先 `state` 核对评论或帖子是否已出现，防重复发送。

- 用户只让准备内容、没让发时，用 `stopBeforePublish` 停在发布前并汇报当前状态。

## 人机验证

- 遇到验证码、人机验证、扫码或短信校验页面立即停下，把页面留给用户手动完成，并说明停在哪一步。

- 不要自动点击、求解或绕过验证，不要反复 `state`/`click` 试探验证框。用户完成后再继续原任务。

