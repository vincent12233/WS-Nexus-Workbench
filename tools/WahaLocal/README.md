# 在 Windows 本机启动 WAHA GOWS

本目录供已有外接 WAHA 部署的用户使用。Windows 0.2.38 完整包的两种内置扫码方式都不需要本工具。启动器只负责本机 WAHA，不会安装或更新 WS Nexus。已使用设备直连的用户无需安装。请仅关联本人有权使用的账号。WAHA 使用非官方 WhatsApp Web 连接，存在断连或账号受限风险，手机能提供的历史记录也可能不完整。

## 首次使用

1. 在 Windows x64 上启动 Docker Desktop，使用 Linux 容器和 Docker Engine 28 或以上。[旧版 Docker 的本机端口可能被同网段设备访问](https://docs.docker.com/engine/network/port-publishing/)。
2. 保持本目录文件在一起，双击 **Start-WAHA.cmd**。首次由 Docker 下载[官方 GOWS 2026.11.1 镜像](https://hub.docker.com/v2/repositories/devlikeapro/waha/tags/gows-2026.11.1)，约 757 MB。启动器锁定版本及摘要。若 Windows 拦截下载的脚本，请先核对来源和文件内容，再按本机安全策略处理。
3. 出现“已就绪”后，输入 **C** 并按回车。在 WS Nexus 0.2.38 打开「消息工作台 → 关联设备」，选择账号和「本机 WAHA」。群组监控请单独在「同步群组」中选择「本机 WAHA」。核对端口 **3000**、独立会话名并粘贴 API 密钥。回到启动窗口按回车清除本次复制的密钥。避免与其他程序共享剪贴板。
4. 每个号码固定使用一个不同的会话名，例如 `assistant01` 和 `assistant02`。按应用提示创建并启动会话，用手机的「已关联设备」扫码。核对本人号码，再授权接收范围。启动器本身不会创建 WhatsApp 会话或扫码。
5. 确认后在工作台点击「开始接收」，或在群组监控确认目录与名册范围。切换连接方式前停止原连接，保留已有配对。

## 日常使用和隐私

- 再次双击可复用已有服务或启动已停止的容器，按 **C** 可再次复制同一密钥。已有容器运行期间可关闭启动窗口。退出 WS Nexus 后 WAHA 仍可独立运行。要停止它，在 Docker Desktop 中停止 `ws-nexus-waha-gows` 容器。启动器不设置开机自启。
- 仅绑定 `127.0.0.1:3000`，关闭管理面板、Swagger、二维码输出和 Docker 容器日志。容器只接收[API 密钥摘要](https://waha.devlike.pro/docs/how-to/security/)。密钥由 Windows 当前用户加密保存在 `%LOCALAPPDATA%\WSNexus-WAHA\local.dpapi`。它可管理此服务的所有会话，请勿分享。
- 配对和历史由 WAHA 单独保存在 [Docker 数据卷](https://waha.devlike.pro/docs/how-to/storages/) `ws-nexus-waha-gows-data` 中，独立于 WS Nexus 加密资料库。请保护本机及 Docker 访问权限。已配对的会话可能随 WAHA 恢复连接。
- 端口被占用、已有同名资源归属不符、密钥缺失或配置不一致时会停止。请用原 Windows 用户核对 Docker Desktop 状态并重试。不要删除数据卷或密钥来排障。

在本目录的 PowerShell 中运行 `.\Test-Offline.ps1` 可检查模拟启动及冲突处理，无需 Docker、账号或网络。
