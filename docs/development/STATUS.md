# WS Nexus 开发交接

2027-01-01 UTC 核对的 main 为 `d53c0442e4cb5c28e8af857716369933492ec307`。已通过 [P0](ROADMAP.md) 的 PR #1 回归门禁，当前进行 P1 交付准备。沿用已合入的 [PR #2](https://github.com/vincent12233/WS-Nexus-Workbench/pull/2) 研发规则。先核对[任务清单](BACKLOG.md)与最新远端状态。

## 当前要接续的工作

1. **WSN-003** 只涉及根目录 AGENTS.md 和三份开发记录。在[文档分支对应的 PR](https://github.com/vincent12233/WS-Nexus-Workbench/pulls?q=is%3Apr+head%3Adocs%2Fwsn-003-continuous-development)核对最终 SHA、Checks 和评审。未获合并批准。撤销时仅回退该文档变更，无程序或数据库迁移。
2. **WSN-004** [Windows 内部验收构建](https://github.com/vincent12233/WS-Nexus-Workbench/actions/runs/53160333862) 已通过，下一步由验收负责人核对下方真机缺口。没有新的设备或授权时，不重复打包。
3. [PR #3](https://github.com/vincent12233/WS-Nexus-Workbench/pull/3) 仍开放。`bf8f64b992277f3f020738fdd887db7b99e167b2` 的 [Checks](https://github.com/vincent12233/WS-Nexus-Workbench/actions/runs/53156921044) 7/7 成功。DNS 自检隔离和 Linux 旧库升级至 v18 的测试预期修复仅在该分支，未计入 main。不要重复修补或覆盖其来源分支。

## WSN-001 已合入的回归修复

[PR #1](https://github.com/vincent12233/WS-Nexus-Workbench/pull/1) 来源 `claude/wonderful-lamport-2oi1ap`，最终 HEAD `a376271d7fdb9d088ed56dadcc172d6b3bd0d831`，已由 `c1ebd0bcee9fc76b1e929aec26b808f451961a31` 合入。修复提交 `bb72a44` 已包含以下断言。用 `git ls-tree` 核实该 PR 最终 HEAD 与上述 main 的对象相同。

| 文件 | Git blob | 核查结果 |
| --- | --- | --- |
| [workbench_multi.py](../../next/tests/workbench_multi.py) | `ef04240470cb9d8917dfec099bc27d3d91ac66d2` | 4 个开关，精确匹配“回车直接发送”且默认关闭 |
| [file_forward.py](../../next/tests/file_forward.py) | `0af209e77baf722d53b4be27188ec142585a0d78` | OGG/Opus 已支持。用 `test.unsupported` 验证格式拒绝，`test.ogg` 冒用仍须因原消息不符而拒绝 |

[最终 Checks](https://github.com/vincent12233/WS-Nexus-Workbench/actions/runs/53129978015) 7/7 成功。四个桌面分片分别通过 65、65、65、64 个场景，去重后 259 个，含下列五项。云端 Linux 在上述 main 上使用缓存依赖、隔离目录和合成数据复测，以下命令退出码均为 0。

```bash
npm --prefix next/ui run build
dotnet build next/Bridge -c Release --no-restore
dotnet build next/Checks -c Release --no-restore
for scenario in workbench_multi file_forward workbench_enter workbench_voice send_voice_ui; do
  python -X utf8 "next/tests/${scenario}.py" || exit 1
done
```

## WSN-002 执行环境与证据来源

- 云端已有 Git 2.56.1、Node 24.22.3、npm 11.19.1、.NET SDK 10.0.405、Python 3.13.5、Playwright 1.66.1 和 Chromium。没有可用 Go 工具链、gofmt 或 PowerShell，WsLogin 和 Translation 本地依赖不完整。未安装新软件。换环境时重新检查工具版本与锁文件。
- GitHub 插件核对 PR、作业及日志，CLI 核对内部归档并触发验收构建。按 [Checks](../../.github/workflows/checks.yml) 区分核心与 UI、Device、四个桌面分片和 Windows。Windows CI 以临时 v15、v16 工作区分别验证升级到 v18、草稿保留和新旧加密备份校验。
- 本机验收由可信设备上的负责人执行。签名须另行批准，密钥和资料留在本机。

## WSN-004 内部验收包与真机缺口

[内部工作流](../../.github/workflows/packages.yml) 使用上述 main、`platforms=Acceptance` 和 `signpath=false`。Windows 托管运行器（系统版本 26100，WebView2 158.0.4370.61）上，常规包和独立验收包的合成安装、切换及回退检查均退出 0。以下 SHA-256 分别来自 GitHub 归档元数据和内部构建日志，使用前须核实提交和下载文件摘要，勿转发或作为正式附件。

| 文件 | SHA-256 |
| --- | --- |
| GitHub 外层归档 `Acceptance-Windows-x64`（ID 18410282063，2027-01-08 15:50 UTC 到期） | `80c47ffe4b2cc0d6bf9d16673f3cc80e0d852006a57d0f597a41f516cd746e43` |
| 内层 `WS-Nexus-Windows-x64-d53c044.zip` | `9f2338cdf87ce3874222af7759646e470506e162d9696bc6d002a58d1e89a785` |

- 尚缺 Windows 11 x64 真机的安装启动、加密备份恢复、迁移与回退、托盘和缩放证据。在独立验收目录按[真机验收单](../next/acceptance-0.5.0.md)执行 A1–A6，按[Windows 说明](../../next/Windows/README.md)核对程序切换与资料隔离。`Rollback.cmd` 只切换同库结构的程序。若需验证 0.4.3，须在另一隔离环境恢复升级前备份，不可覆盖 v18 工作区。
- 尚缺授权测试手机与四类测试账号的 B1–B8、C1–C4，包括引用、附件与语音实际播放、断网恢复和账号隔离。先同时在线 8 小时，通过再延长至 72 小时。发现停止项立即暂停并保留脱敏证据。
- 合成测试不能替代以上验收。签名后的安装、卸载、升级和发布者检查均未执行。未经批准不得访问真实资料、签名、合并或发布。
