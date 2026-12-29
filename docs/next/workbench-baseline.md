# 消息工作台 · 第一阶段验证记录

基于 Windows 0.4.3 的源码 `cb05401`。本记录把本机模拟、Windows 桌面和手机结果分开。所有自动化样本均为合成资料。业务库保持 v15。

## 可复现的基线

在仓库根目录使用 .NET 10、Node.js、Python、Playwright 和 Chromium。先按项目说明安装前端依赖，再执行下列命令。测试使用临时加密工作区和模拟设备，无需扫码。

```sh
npm --prefix next/ui run build
dotnet build next/Bridge -c Release
dotnet build next/Checks -c Release
python -X utf8 next/tests/workbench_baseline.py
python -X utf8 next/tests/chrome_workspace.py
python -X utf8 next/tests/multi_inbox.py
```

基线脚本逐项核对再输出 JSON。任一项不同即报告角色、账号代号、场景、实测与期望。可在临时副本里把发送 `SHARED` 的次数从两次改成一次以验证去重检查能发现差异。

| mode | role | accountAlias | scenario | observed | source |
|---|---|---|---|---|---|
| chrome | 四类聊天账号 | 合成 | 网页与采集分离 | 本地收件记录只读，网页登录和持续接收独立 | Chromium 和 ChromeCaptureChecks |
| bridge | assistant | A / B | 同一客户、同一外部标识重复到达 | 各有一条来信，各记一次重复。标记 A 已读不影响 B | 模拟设备 |
| bridge | third | T | 同一客户第三条独立会话 | 草稿、消息和已读状态独立 | 模拟设备 |
| bridge | assistant / third | A / B / T | 只收授权 | 不能发送，不回传已读，不接收授权之外的号码 | 模拟设备 |
| bridge | assistant | A / B | 未交付的附件 | 仅 A 有附件草稿 | 模拟设备 |
| bridge | support / vip | S / V | 同一群、同一消息标识 | 各自一条，S 发送中断仅 S 待核对 | 模拟设备 |
| bridge | monitor | M | 独立监控 | 5 个聊天接收任务和 1 个监控任务 | 模拟设备 |

## Windows 与手机验收单

以下项目均为待测。只在独立工作区用获准的测试账号和合成文字执行。避免上传生产聊天、客户号码、设备凭据及二维码。

1. Windows 完整构建后正常启动。记录 Chrome 模式的进程数、私有工作集、空闲 CPU 和消息条数。相同电脑、账号数和时间窗口切到自研模式再测，核对设备及监控各恢复一次，检查是否打开聊天网页或残留重复进程。模拟结果不能推算 Windows 资源降幅。
2. 手机 A 关联测试助理，手机 B 充当已关联客户。B 发带唯一编号的外语文字。核对桌面仅出现一次、对话归属正确、未开启翻译前无模型调用、未额外授权时无已读回传。手机 A 自行发出的文字也只能记录一次，方向应为我方。
3. 桌面用中文起草并校对译文。先取消一次，再确认一次。B 只收到核对过的外语文字。切换另一助理、断网、锁定、关闭本机模型并重复操作。对照 A 和 B 核实内容与条数。
4. 在交付后、确认前中断桌面进程。重开检查待核对提醒和重复提交拦截。以两端手机为准登记结果。测试停用、换绑和原有 Whatsmeow 账号恢复，确认没有自动切换连接方式或继承发送权。
5. 切回 Chrome 后核对草稿、设备配对、原网页资料、接收范围与监控任务。记录 Windows 版本、构建号、设备代号、各步骤时间、内存和实测结果。任一错发、静默重发、授权越界或资料丢失均暂停扩大使用。
