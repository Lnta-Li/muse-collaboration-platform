# 浏览器控制安装包（给 Muse 的安装说明）
用户从多AI协作平台复制本安装包粘贴到对话框。包内 pairing.json 含中继地址与一次性配对码（10分钟、单次）。不分成员、不用填令牌、不用保险库。
## 安装
```bash
mkdir -p ~/workspace/custom-connectors/custom.collab-browser-control/bin ~/workspace/custom-skills/collab_browser_control
cp bin/browser_control.py pairing.json ~/workspace/custom-connectors/custom.collab-browser-control/bin/
cp SKILL.md skill.yaml ~/workspace/custom-skills/collab_browser_control/
chmod +x ~/workspace/custom-connectors/custom.collab-browser-control/bin/browser_control.py
python3 ~/workspace/custom-connectors/custom.collab-browser-control/bin/browser_control.py '{"action":"help"}'
```
首次运行脚本自动用 pairing.json 兑换配对码，长期凭据存同目录 credential.json（0600），不要回显或发聊天。help 返回 ok:true 即完成。配对码失效请用户回应用重新复制安装包，不要重试旧码。之后按技能 collab_browser_control 操作浏览器。
