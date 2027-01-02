# 消息工作台 · 第一阶段验证记录

Windows 现已统一使用内置界面，不再需要切换模式。助理私聊已支持引用回复和附件。请参阅[当前工作台使用指南](workbench-media.md)。下文记录第一阶段的功能范围和基线。

基于 Windows 0.4.3 的源码 `cb05401`。本记录把本机模拟、Windows 桌面和手机结果分开。所有自动化样本均为合成资料。当时的业务库为 v15，0.5.0 已升级至 v17。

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

## 第一阶段怎样使用

本分支增加了 Windows 自研模式。已发布的 0.4.3 安装包没有这个开关。Windows 由宿主确定当前模式，本机偏好独立于业务库和配对资料。没有偏好时保留 Chrome，设置损坏时回到 Chrome 并在设置中提示。

1. 进入「工作区设置」的「工作区」页，选择「切换到自研工作台」。核对草稿、待核对数量，完成当前发送后选择「确认下次启动切换」。在系统托盘完全退出再打开。重新启动前可以撤销。保留接收计划时使用普通退出。
2. 打开「消息工作台」和「关联设备」。新助理默认使用 Baileys，已有设备使用原配对。只有网页登录的账号可能需要用手机重新扫码。独立核对本人号码和接收范围。快捷登录会请求全部私聊文字和历史，使用前先确认处理范围。
3. 进入助理私聊，核对输入框上方的发件账号和收件号码。接收与发送分别授权。选择「开启回复」允许本次连接在接收范围内逐条回复已关联客户和有来信的未建档号码。该授权不开放附件或已读回传。
4. 需要双语时先在助理授权中开启私聊归档、模型使用和双向翻译。Windows 完整安装包已包含离线模型。选择「内置离线翻译」无需另装软件、配置端口、下载模型或申请密钥。需要使用已有服务时，可手动选择「高级 · Ollama」并填写本机离线模型名和端口。该选项只访问本机回环地址，请确认服务自身也在离线推理。
5. 在对话中选「开启双语翻译」并确认。只处理当前获准会话的可见外语文字来信和回复草稿。单次最多 100 条，锁定后需要重新授权。原文留在气泡内，中文译文显示在下方。译文预览可以编辑，不写成客户档案。关闭、改稿、切换会话或锁定都会影响临时预览。
6. 选择回复语言并输入中文，核对译文里的数字、网址和邮箱。选择「预览发送」或按回车，核对账号、号码和实际发送文字，再勾选确认并提交。翻译出错可重试或主动选「发原文」。助理已启用的中文拦截仍然有效。
7. 明确提交失败时保留原稿。结果未知时保留实际外发文字，不自动重发。在手机核实后登记结果。需要恢复原入口时按第 1 步改选 Chrome 网页并完全退出重启。

内置翻译支持中文与 14 种外语。来信自动识别语种，发信以中文为源语言。极短句、混合语言、金额和专有名词容易出错，请以确认窗口中的实际内容为准。首次翻译会加载本机模型，空闲约 90 秒后释放。超时、内容过长或组件异常时会保留原文，不自动改用其他服务。参见[离线组件的构建和验证](../../next/Translation/README.md)。

助理私聊收到设备来信后即可回复，不会自动建档。三方私聊、客服群和 VIP 群可在各自授权范围内手动回复文字和附件。监控号独立运行。Whatsmeow 和 WAHA 沿用各自绑定，无自动切换。

## 第一阶段验证范围

在完成前述构建后执行以下检查。界面场景在 Linux 使用 Chromium 加载真实前端，测试进程加载 Windows 模式脚本和桌面核心。设备进程和本机模型使用测试替身。测试不会向 WhatsApp 发送真实消息。

```sh
npm --prefix next/ui test
dotnet run --project next/Checks -c Release
python -X utf8 next/tests/workbench_modes.py
python -X utf8 next/tests/workbench_focus.py
python -X utf8 next/tests/workbench_send.py
python -X utf8 next/tests/workbench_translation.py
python -X utf8 next/tests/workbench_bilingual.py
python -X utf8 next/tests/workbench_offline.py
```

| 验证路径 | 本轮观察 |
|---|---|
| workbench_modes | 真实鼠标、键盘可确认，脚本点击被拒绝。可撤销重启安排，两次重启后恢复原模式 |
| workbench_focus | 同一客户在两个助理账号间切换 100 次，账号、消息和草稿均对应当前会话 |
| workbench_send | 预览后篡改文字被拒绝，明确失败恢复中文原稿，结果未知保留外发内容并阻止重复提交 |
| workbench_translation | 跨账号取结果、过期草稿、撤权、超时、重定向、锁定后返回均受保护 |
| workbench_bilingual | 西语来信和中文译文同屏。1,200 错译成 12,000 触发提醒，手改译文可保留，输入法选词不提交，确认后模拟设备只收到一条西语回复。本地服务出错后可明确选择原文再预览 |
| Windows 构建 | Linux 交叉编译使用 EnableWindowsTargeting，跳过依赖 Windows 工具的 PRI 资源生成。完整打包、WinUI 运行、真机对照及实际翻译质量待测 |

以上结果只覆盖所列范围。真实账号使用前还需核对平台使用条件、聊天处理授权和本地数据保留要求。

### 初版 M1 自动化结果

- 前端 161 项全部通过，桌面核心全套检查通过。首次全套检查的保留域名测试在当前网络收到超时，复测为检查进程设置 `RES_OPTIONS='timeout:1 attempts:1'` 后得到预期的 DNS 失败分类。未改产品或测试断言。增加损坏设置提醒后，又单独运行了模式与 Chrome 检查。
- 前端、Bridge、Trial 和 Windows 交叉编译通过。Windows 检查未生成 PRI 资源或安装包。
- 25 个 Python 场景通过，包含上面 6 个 workbench 场景。其余场景可从仓库根目录按下列命令复测。原有快捷登录和备用引擎测试覆盖兼容性，不代表自研模式已开放这些路径的发送权限。

```sh
for scene in chrome_workspace multi_inbox unified_inbox receiver_resume_ui locked_receive \
  private_submission send_restart locked_sending drafts chat_composer chat_first chat_receipts \
  inline_translation translation_guard_ui chat_search customer_board group_reply_board \
  embedded_engine_ui quick_pairing
do
  python -X utf8 "next/tests/$scene.py" || exit 1
done
```
