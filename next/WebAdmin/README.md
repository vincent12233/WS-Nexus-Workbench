# WS Nexus Web 管理后台

这个站点独立运行在云端。桌面设备只向配置的 HTTPS 站点发起出站请求，不会在电脑上开启管理端口。管理员用浏览器管理多台已配对设备。一个实例对应一个组织、一套管理员凭据和一个持久数据卷。当前不提供员工分权、跨组织隔离和高可用集群。

## 部署到托管 Docker 平台

选择支持长期运行、HTTPS 域名和可写持久卷的 Linux 服务。为这套后台分配一个独立域名，使用单副本，停用自动休眠和横向扩容。需要支持按顺序停旧实例再启动新实例。只给 HTTPS 入口开放公网访问。

1. 可上传独立部署包并使用 Dockerfile 构建。构建目录为包根目录，在完整仓库中为 `next`，Dockerfile 路径为 `WebAdmin/Dockerfile`。构建命令示例为 `docker build --file WebAdmin/Dockerfile --tag ws-nexus-web-admin .`。应用目录只需协议文件、版本配置及 WebAdmin 下列出的源文件。
2. 如已有预构建的 Linux AMD64 镜像归档，可用 `docker load --input ws-nexus-web-admin.tar.gz` 导入，再通过组织批准的私有镜像仓库交给平台。镜像内不含登录密码、数据库密钥、用户资料或 Windows 桌面程序。
3. 将持久块存储挂载到 `/data`，让容器用户 UID 1654 具有目录读写和创建文件权限。请使用支持 SQLite 文件锁的本地文件系统。健康检查使用 `GET /healthz`，成功返回 HTTP 200 空响应，只表示进程已启动。容器默认监听 8080，平台注入的 `PORT` 也可使用。
4. 在平台的机密和变量界面填写下表。平台负责 HTTPS 时，确认平台强制 HTTPS、阻止外部直接访问容器，并覆盖来自浏览器的转发头。配置独立域名后再配对桌面。
5. 用浏览器登录后台，确认空状态正常，按下文连接一台验收设备。重启云端容器并重新登录，核对设置和设备仍然存在，再接入其他设备。

| 变量 | 填写方式 |
| --- | --- |
| `NEXUS_WEB_ORIGIN` | 实际对外的 HTTPS 根地址，例如 `https://admin.example.com`。反向代理需保留该 Host。不能使用路径前缀 |
| `NEXUS_WEB_PASSWORD` | 独立管理员密码，16 至 512 个字符。建议用密码管理器生成和保存 |
| `NEXUS_WEB_DATA_KEY` | 独立 SQLCipher 密钥，至少 32 个字符。建议使用随机生成的长密钥，单独备份，重新部署时必须保持原值 |
| `NEXUS_WEB_DATA` | 持久目录的绝对路径。镜像默认 `/data` |
| `NEXUS_WEB_EDGE_TLS` | 平台私有入口终止 TLS 且覆盖 `X-Forwarded-Proto` 为 `https` 时设为 `1`。如果容器端口可被直接访问，请勿开启 |
| `NEXUS_WEB_PROXY_IP` | 有固定反向代理时可填受信任代理的单个 IP，让服务只处理来自该地址的一跳转发头。与 `EDGE_TLS` 二选一 |

使用 Kestrel 直接提供 TLS 时，省略两种代理变量并通过平台密钥挂载配置证书。密码与数据密钥也可改用 `NEXUS_WEB_PASSWORD_FILE` 和 `NEXUS_WEB_DATA_KEY_FILE` 指向机密文件。不要把密钥写进镜像、源码、命令历史或构建参数。请勿记录请求正文、Cookie、配对码或 Authorization 标头。仅对浏览器路径启用额外的身份网关时，保留 `/device/` 的设备令牌验证链路。

## Railway 托管部署

Docker 运行在 Railway 项目中的独立服务。仅上传专用构建目录，避免将桌面工程、数据和凭据传到构建环境。Railway 免费计划按平台规则会休眠，首次访问可能需要等待唤醒，额度用尽时服务暂停。详见 [Railway Free](https://docs.railway.com/pricing/free-plan) 和 [持久卷限制](https://docs.railway.com/volumes/reference)。

1. 挂载专属持久卷至 `/data`，在服务内分配 Railway 域名并指向 8080 端口。使用一个副本，无 TCP 代理。设置实际的 `NEXUS_WEB_ORIGIN`、独立密码和密钥、`NEXUS_WEB_EDGE_TLS=1`、`PORT=8080`。在平台服务设置中配置 Dockerfile 路径为 `Dockerfile`，HTTP 健康检查为 `/healthz`，超时 120 秒，失败时最多重启 3 次。
2. 用 PowerShell 7 和 .NET 10 或更高版本 SDK，从仓库根目录运行 `./next/WebAdmin/railway/Bundle.ps1 -Destination <全新空目录>`。构建脚本会检查发布文件清单。确认 Railway CLI 关联的项目、环境和服务后，使用 `railway up <该目录> --path-as-root --service <服务ID> --project <项目ID> --environment <环境ID> --detach`。不要从仓库根目录不带路径直接上传。
3. Railway 卷可能由 root 持有。专用入口只初始化已挂载的专属卷目录权限，随后以 UID 1654 启动 .NET 进程。缺少该卷时主动退出。更新前保留既有持久卷和数据库密钥，单副本重启会有短暂停顿。
4. 管理密码可在有权限的 Railway 项目中打开 `nexus-admin → Variables → NEXUS_WEB_PASSWORD` 查看。请将 `NEXUS_WEB_DATA_KEY` 作为独立的恢复密钥妥善保管。不要与管理密码混用，也不要将机密值提交到代码库。

## 配对和同步

在已解锁的 v0.4.0 桌面端打开「Web 管理」，核对预填的 [Railway 管理站点](https://nexus-admin-production-25c847e2.up.railway.app) 后，点「在浏览器打开管理后台」。自建服务的用户请先替换地址，并自行在浏览器中打开该网站。更换地址会清空已输入的配对码并重置授权勾选。

登录网站后点击「添加设备」，填写不含姓名、号码的设备别名。在桌面端粘贴一次性配对码，核对授权后连接。配对码有效期为 10 分钟，仅显示一次。首次配对以桌面当前五项设置建立版本 1。绑定后这五项由网站统一管理。断开后保留最后应用的偏好。

- 网站可以设置自动锁定、桌面通知、关闭窗口行为、深浅模式、信息密度。管理员可以关闭自动锁定，配对前请确认对方可信。设置按设备和修订号保存，有冲突时请重新加载后确认。
- 解锁期间桌面约每分钟上报一次，应用设置后会在下一轮上报修订号。可手动点「立即同步」。设备锁定、退出或断网期间无法下发。超过 150 秒未上报时，网站提示当前显示的是旧快照。后台更新失败不会拦截原有 WhatsApp 收发。
- 仅上报应用版本、系统类型、按用途汇总的账号数量和状态、当天收发总数、托管内存、资料库大小、备份间隔和自动化开关。消息数按设备当地日期计算，含本机记录和导入。可接收账号要求已在线且有有效接收范围，客服和 VIP 还需选群。
- 聊天正文、客户资料、手机号、头像、WhatsApp 连接凭据和完整工作区设置留在桌面。扫码、选群、发送及已读授权仍需在设备上完成。网站没有远程执行命令或解锁资料库的接口。
- 从网站撤销设备会删除云端设备快照与配置，保留操作记录。桌面下次同步时解除管理。从桌面断开会立即移除本机密封凭据并尝试通知网站。断网或在配对未完成时退出，请到网站核对并移除残留的设备或配对码。

## 运维和验收

服务保留每台设备的最新状态及最多 1,000 条操作记录，界面展示最近 100 条。浏览器登录有效期为 8 小时，退出或服务重启会令相关会话失效。更换管理员密码需重启服务。数据库密钥与登录密码独立，更换数据库密钥环境变量不会转换已有数据库。

备份时停止单实例服务，对整个持久卷做一致性快照并单独保管数据库密钥。恢复前保留原卷，再在隔离环境核对。恢复到旧快照后，撤销恢复点之后曾解除授权的设备并重新核对配对关系，避免旧授权重新生效。桌面确认版本超前时，请撤销并重新配对。

仓库内可运行 `python next/tests/web_admin.py` 验证 HTTPS 服务和持久化，运行 `dotnet run --project next/Checks -c Release -- --web-admin` 验证桌面授权、设置合并和离线处理。服务测试只启动临时回环实例，不修改系统证书信任。代理配置可参考 [ASP.NET Core 反向代理说明](https://learn.microsoft.com/en-us/aspnet/core/host-and-deploy/proxy-load-balancer?view=aspnetcore-10.0)，镜像归档参见 [.NET SDK 容器构建参数](https://learn.microsoft.com/en-us/dotnet/core/containers/publish-configuration)。
