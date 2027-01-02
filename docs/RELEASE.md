# 正式版发布

GitHub Releases 仅发布正式版，标签固定为 `v主版本.次版本.修订号`。禁止发布候选版、预发布版、测试版或开发包。版本必须高于当前 Latest，已有标签及已发布附件不得覆盖。失败时停止，修复后再发布。

## Windows x64 发布准备

在同一个提交中同步 `next/Directory.Build.props`、`next/ui/package.json`、`next/ui/package-lock.json`（根版本及空包名的版本）和 `next/Mac/Info.plist` 的产品版本号。合入 main 后，不要预先创建标签。仅接受本仓库 [内部构建](https://github.com/vincent12233/WS-Nexus-Workbench/actions/workflows/packages.yml) 在 main 最新提交上成功生成的归档，保留期为 7 天。记录对应的数字归档 ID，工作流运行 ID 与归档 ID 不同。

使用 Windows 11 x64 发布机，准备 PowerShell 7.4+、Python 3.11+、Windows SDK SignTool、7-Zip 和 WebView2。当前用户的个人证书库必须有与 `Assets/ReleaseSigner.cer` 配对的有效证书和私钥。通过 Git Credential Manager 登录，或在当前进程提供具有仓库内容和 Actions 写入权限的 `GH_TOKEN`。密钥保留在发布机上，不要上传私钥或提交凭据。

### v0.5.0 首次从 Workbench 发布

0.5.0 起由 `vincent12233/WS-Nexus-Workbench` 发布，0.4.3 及更早版本属于原仓库 `WS-Nexus-Desktop`。首次发布时本仓库没有 Latest，脚本只在 GitHub 明确返回 404 时以 `v0.4.3` 作为版本下限，其他错误一律停止。发布后改为比对本仓库的 Latest。

发布前逐项确认：

1. GitHub Actions 可以运行，拉取请求检查已通过，合入后 main 上「Publish stable Windows release」的 `check` 任务也已通过。
2. 在[本仓库规则](https://github.com/vincent12233/WS-Nexus-Workbench/settings/rules)中建立标签保护，拦截 `v主版本.次版本.修订号` 以外的标签，并禁止更新和删除已有标签。原仓库的规则不会随代码迁移。
3. 签名按[签名政策](CODE_SIGNING.md)使用 SignPath。在本仓库配置来源验证、三个 Actions 变量和 `SIGNPATH_API_TOKEN`。原项目证书例外不包含 0.5.0，一键发布工具也不支持此版本。如需使用，须另行批准并修改政策与脚本。
4. 签名电脑上的项目私钥仍用于授权发布摘要。从新仓库重新克隆 main，不要在原仓库的工作目录中发布。
5. 核对拉取请求的「Windows upgrade and setup checks」已通过。它在 Windows 上用旧版测试桥验证 v15、v16 资料库升级，并演练安装和回退。
6. 运行「Build desktop packages (internal)」并选择 Acceptance，取得独立验收包，按[真机验收单](next/acceptance-0.5.0.md)完成测试后再签名。验收包不能作为发布附件。

本版资料库为 v22。升级前的加密副本、回退限制和旧版下载方式见[升级到 0.5.0](../next/Windows/README.md#升级到-050)。企业后台须先于安装包升级，见[切换顺序](next/enterprise-readiness.md#从-043-及更早版本切换到-050)。

### v0.4.1 Windows 本机构建与签名

仅 v0.4.1 沿用本机完整回归、构建和原项目证书签名流程。确认远端 `main` 的合并提交、源码树和本地回归结果一致，核对 Latest 和版本标签。使用干净的 `main` 工作副本执行 `scripts/windows-package.ps1`，保存原始 ZIP 摘要。核对四个程序文件的版本及提交，使用原项目证书逐一签名，更新文件清单并重新打包，再用同一份目录封装并签名安装器。每份签名都必须带 DigiCert RFC 3161 时间戳。

复核发布者、时间戳、包内清单、安装器与 ZIP 的文件一致性，执行隔离安装、启动、同版切换和回退检查。仅在本机保存成品与摘要。公开发布需单独授权，沿用 main 的正式发布流程。

首次解锁旧库会先保留加密副本，再升级至 v15。v0.4.0 及更早版本无法打开 v15。安装包回退不会降级资料库，回看旧版须使用升级前的备份。

### v0.4.0 Windows 签名与验收

本次原项目证书例外仅适用 0.4.0。PR 的核心、界面和桌面四个分片须全部通过。合入 main 后，从最新提交派发 Windows 内部构建，关闭 `signpath`。核实成功运行的 ID、提交和 `Build-Windows-X64` 归档 ID 及 SHA-256。在干净的 main 签名工作区执行 `./scripts/release-windows.ps1 -ArtifactId <归档ID> -BuildRunId <运行ID> -ArtifactDigest <sha256:摘要>`，省略 `-Publish`。检查四个程序文件及安装器的项目签名和 DigiCert 时间戳，复核安装器和 ZIP、临时安装、启动和回退。公开发布另需授权。

使用临时工作区核对 [Web 管理](../next/WebAdmin/README.md) 的配对、下发和解除，移除验收设备。升级前保留加密备份。沿用 v14，旧版不能识别同秒补收的群消息未读标记，回退需用升级前副本。真实收发和手机端未读变化须另外使用获授权的设备验收。

### v0.3.4 Windows 签名与验收

本次新增的原项目自签名证书例外仅适用于 v0.3.4。合并后从最新 main 运行 Windows 内部构建，关闭 `signpath`。核对提交、工作流运行 ID、`Build-Windows-X64` 归档 ID 和 SHA-256。在原签名电脑上从托盘完全退出 WS Nexus，使用与构建提交一致的干净 main 目录运行以下命令。

```powershell
pwsh -NoProfile -File ./scripts/release-windows.ps1 -ArtifactId <数字归档ID>
```

仅验收时省略 `-Publish`。核对四个项目文件和安装器的证书及 DigiCert 时间戳，比较安装器和 ZIP 的内容，校验 `SHA256SUMS.txt`，用临时资料检查安装、启动、同版切换和回退。Windows 可能提示未知发布者。验收后保留本机成品，另行取得公开发布授权后才能使用发布命令或一键发布工具。

升级前另存加密备份并保留密码。v0.3.4 首次解锁旧资料库时先生成加密副本，再迁移到 v14。请单独验证 v13 升级、再次解锁和旧备份恢复。v0.3.3 及更早版本无法打开 v14。`Rollback.cmd` 只支持有安装记录且资料库结构相同的程序回退，无法将 v14 降至 v13。复查旧版时请在独立环境使用升级前副本。

### v0.3.3 Windows 签名与验收

本次仅为 v0.3.3 增加原项目自签名证书例外。合并后从最新 main 重新构建 Windows 归档，核对提交、运行 ID、归档 ID 和 SHA-256。使用原签名电脑运行 `release-windows.ps1`，仅签名验收时省略 `-Publish`。确认四个项目文件与安装器均有 DigiCert 时间戳，核对安装器内容、完整 ZIP 和 `SHA256SUMS.txt`，检查安装、启动与回退。Windows 可能提示未知发布者，请保留系统保护设置。

沿用 v13 资料库。功能验收见[消息同步中心](../next/Device/README.md#033-消息同步中心)。重点检查私聊、客服群和 VIP 群的断线补收、去重、发送中断核对及手机已读。使用获授权设备另行核对真实收发和手机上的未读数。

### v0.3.2 Windows 签名与验收

仅为 v0.3.2 延续原项目证书例外。使用 main 的 Windows 内部构建和原签名电脑，为四个项目文件和安装器分别添加 DigiCert 时间戳。只做签名验收时运行下文的 release-windows.ps1，省略 -Publish。核对安装器、完整 ZIP 和 SHA256SUMS.txt，勿分发内部构建归档。Windows 可能提示未知发布者，无需导入证书。

本版保留 v13 资料库。核对快捷扫码、私聊范围（含归档）、客服和 VIP 选群、切换时未读数保持不变、手动阅读后的手机已读同步，以及锁定和重连后的授权。真实收发和手机同步须用获授权设备单独验收。

### v0.3.1 发布范围与说明核对

本次计划仅发布 Windows 11 x64（22621 或更高版本）手动安装包，沿用原项目自签名证书和 DigiCert 时间戳。请在发布说明中提醒用户安装 WebView2、保存加密备份与密码，并从托盘完全退出旧版。已有 v13 工作区无需迁移。使用完整解压包中的 `Rollback.cmd` 回退程序时，须有上一次安装记录且资料库结构相同。回退不会降级资料库。

本版包含未单独发布的 0.2.40、0.2.41 和 0.3.0：新界面、计时待回复、译文差异核对、常用语管理、连接自检、断线与存储故障后的自动恢复，以及本机运行日志。验收时核对新界面的缩放和启动速度，休眠唤醒和切换 VPN 后能否自动恢复接收，运行日志能否导出且不含号码和消息。再用扫码账号核对等待时间、手机回复后移出列表、发送失败标记和断网提示，并确认常用语列表打开时按 Enter 不会发送。自动恢复沿用上一版规则，重连不恢复发送、自动已读回传和群管理权限。两套引擎的初次配对见[内置备用连接](next/whatsapp-connections-0.2.38.md)。检查两个引擎的组件、源代码归档与许可文件是否随包分发。核对发布说明中的消息功能时，请区分本机未读、本人其他设备的已读信号和对方回执。助理与三方私聊的自动已读回传默认关闭，需按连接单独授权。三方旧记录仍仅保存在本机。群成员回执只代表相应成员。补收范围取决于设备提供的历史记录。真实设备上的表现须按[手机与工作台验收清单](next/whatsapp-sync-0.2.37.md)另行核对。

### 生成 v0.2.36、v0.2.37、v0.2.38、v0.2.39、v0.2.40、v0.3.1、v0.3.2、v0.3.3、v0.3.4 或 v0.4.0 一键签名发布包

在干净的 main 目录使用 PowerShell 7.4+ 和已登录的 GitHub CLI。等 Windows 内部构建成功后，将归档 ID、离线工具目录和已有输出目录传给生成脚本。此步骤只生成发布工具包，不创建草稿、标签或公开附件。

```powershell
pwsh -NoProfile -File ./scripts/new-publish-kit.ps1 -ArtifactId <数字归档ID> -ToolDirectory <工具目录> -Destination <输出目录>
```

工具目录需包含 Windows SDK Build Tools 的 `sdk.nupkg`、`python.nupkg`、`7zr.exe`、`7z2606-x64.exe` 和 `nsis.zip`。下载来源和摘要见 [签名工具](../scripts/windows-release-tools.ps1) 和 [安装器](../scripts/windows-installer.ps1)。生成时校验五个文件和 GitHub 构建来源。发布工具包仅用于原签名电脑，勿将其作为应用安装包分发。

仅在获得公开发布授权后操作。在原 Windows 签名电脑上使用保存证书的用户登录，核对工具包摘要，将 ZIP 完整解压到新目录，保留随包的 `tools` 文件夹。从托盘退出 WS Nexus 后，双击本次构建生成的 `Publish-WS-Nexus-0.3.4.cmd`。若启动时 WS Nexus 仍在运行，v0.3.4 脚本会显示进程号，最多等候 5 分钟。请保存工作，等消息发完再从托盘完全退出。脚本会自动继续，不会强制结束进程。超时后本次操作停止。工具、托盘进程和证书检查分别显示结果。证书检查失败时请核对当前用户的原证书、私钥及有效期。旧版脚本仅适用于各自绑定的历史构建。

此操作会签名、执行隔离验收并**公开发布**，不会升级本机应用。仍需联网访问 GitHub 和时间戳服务。脚本重新克隆 main，使用随包工具，核对提交、工作流、归档及其 SHA-256。主分支变化或归档过期时，按最新提交重新构建并生成工具包。工具校验失败时请勿绕过检查。发布请求发出后如中断，先核对 GitHub 草稿、工作流及 Latest。不要重复提交。

### 仅发布 v0.2.33、v0.2.35、v0.2.36、v0.2.37、v0.2.38、v0.2.39、v0.2.40、v0.3.1、v0.3.2、v0.3.3、v0.3.4 或 v0.4.0

`-PublishOnly` 会公开发布，须另行取得授权。在原 Windows 11 x64 签名电脑上完全退出 WS Nexus，然后在本次构建对应的干净 main 目录中运行以下命令。它会准备工具、校验构建、执行安装与回退验收，并提交正式发布请求。核对 Latest、标签、提交和三个公开附件后结束，不升级签名电脑上的应用，不读取日常资料库。不要再重复执行其他发布命令。

```powershell
pwsh -NoProfile -File ./scripts/publish-and-upgrade.ps1 -PublishOnly -ArtifactId <数字归档ID> -Commit <40位提交号>
```

### v0.2.29、v0.2.30、v0.2.32、v0.2.33、v0.2.35、v0.2.36、v0.2.37、v0.2.38、v0.2.39、v0.2.40、v0.3.1、v0.3.2、v0.3.3、v0.3.4 和 v0.4.0 使用原项目证书

1. 在内部构建选择 `main` 和 `Windows`，关闭 `signpath`。记录成功任务的 `Build-Windows-X64` 归档 ID。保持归档内的原始 ZIP 不变。内部归档不能直接作为正式发布附件。
2. 在原 Windows 签名机上使用与构建提交一致、没有未提交改动的 main 工作目录。脚本使用本机项目证书为主程序、Windows 和 Core 程序集及卸载程序签名，更新 `Nexus.files.sha256`，重打 ZIP，再封装并签名 Setup.exe。每份签名都需 DigiCert RFC 3161 时间戳。证书、私钥或时间戳不可用时停止发布。
3. 一键发布、仅发布命令与下方「签名机验收与发布」三种入口只选一种。发布说明须注明使用项目自签名证书，Windows 可能提示未知发布者。请提醒用户先备份并完全退出。v0.2.29、v0.2.30 正式版使用 v12。v0.2.32、v0.2.33、v0.2.35、v0.2.36、v0.2.37、v0.2.38、v0.2.39、v0.2.40、v0.3.1、v0.3.2 和 v0.3.3 直接沿用 v13 资料库。首次解锁旧库时会先保存加密副本，再升级至 v13。v0.2.30 正式版及更早版本无法打开升级后的资料库。v0.3.4 使用 v14，须按上文的 v0.3.4 说明核对迁移和回退限制。

#### 发布 v0.2.32 后升级签名电脑

如果签名电脑已安装旧版本，请先保存加密备份，从托盘完全退出 WS Nexus。已是 v13 的工作区无需降级或重新迁移。在干净的 main 目录中，用本次 Windows 归档 ID 和完整提交号运行以下命令。它会发起正式发布，和下文的手动发布命令只需选一种。

```powershell
pwsh -NoProfile -File ./scripts/publish-and-upgrade.ps1 -ArtifactId <数字归档ID> -Commit <40位提交号>
```

脚本会校验所需工具，缺少时下载并核对摘要。构建包和发布附件下载显示进度，单次读取 40 秒无数据时自动重试。续传时会核对字节范围，全部接收后检查长度和 SHA-256。签名、验收和发布通过后，会回下载三个公开附件，核对 Latest、提交号和摘要。再次运行遇到相同的正式版时只核验并尝试升级。若已有草稿，请检查发布任务，勿重复提交。

升级在当前用户的电脑上进行。脚本会将加密主库副本保存至 `%LOCALAPPDATA%\WSNexus-Upgrade-Backups`，不复制配对文件。请在安装器中确认升级，等脚本核对程序、回退记录及升级前后的主库摘要后再打开软件。取消安装不会撤销已完成的公开发布。

#### v0.2.32 发布后单独升级

如果发布已成功但本机尚未升级，请从托盘完全退出，使用 `pwsh -NoProfile -File ./scripts/upgrade-0.2.32.ps1 -Commit <正式版40位提交号>`。可附加 `-PreviousCheckout <原签名目录>`，复用已通过公开摘要核对的附件。脚本只安装指向指定提交的最新正式版，不发起签名或发布。它核对旧版的项目签名、时间戳、文件清单与程序版本，在本机保存加密库副本后启动安装器。

### 除 v0.2.32、v0.2.33、v0.2.35、v0.2.36、v0.2.37、v0.2.38、v0.2.39、v0.2.40、v0.3.1、v0.3.2、v0.3.3、v0.3.4、v0.4.0 和 v0.4.1 外，v0.2.30 以后的版本使用 SignPath

免费签名申请须经 SignPath Foundation 审核。未获批或无法验证签名时停止发布，不回退到项目自签名。保留已发布的历史附件。[Code signing policy](CODE_SIGNING.md) · [隐私政策](PRIVACY.md)

1. 获批后，维护者在 GitHub 和 SignPath 启用多因素认证。按 [GitHub 集成说明](https://docs.signpath.io/trusted-build-systems/github) 为本仓库配置来源验证，限制为 main 上的 `.github/workflows/packages.yml` 和 GitHub 托管的 Windows 构建。签名策略必须要求人工批准。
2. 与基金会核对并导入 [windows-binaries](../scripts/signpath/windows-binaries.xml) 和 [windows-setup](../scripts/signpath/windows-setup.xml) 两份配置，名称分别用文件名去掉扩展名。两次请求都传入同一 `version` 参数，格式为三段正式版号加 `+` 和完整提交哈希。仅签自有文件，保留上游文件原状。
3. 设置 GitHub Actions 变量 `SIGNPATH_ORGANIZATION_ID`、`SIGNPATH_PROJECT_SLUG`、`SIGNPATH_POLICY_SLUG`。将仅能提交请求的令牌存入 Actions Secret `SIGNPATH_API_TOKEN`。切勿给令牌审批权，切勿将令牌写入仓库或日志。使用正式策略，不能用测试证书。
4. 在内部构建选择 `main` 和 `Windows`，启用 `signpath`。先核对并批准四个程序文件，再批准使用这些文件封装的 Setup.exe。每次审批等待上限为一小时。记录成功任务的 `Signed-Windows-X64` 数字归档 ID。本机项目私钥仅用于授权发布摘要。

### 签名机验收与发布

从干净的 main 仓库根目录运行下列命令，将 `<数字归档ID>` 替换为上一步的数字。省略 `-Publish` 可只在本机完成该版本的签名、打包和验收，不创建 GitHub 草稿。

```powershell
pwsh -NoProfile -File ./scripts/release-windows.ps1 -ArtifactId <数字归档ID> -Publish
```

脚本自动查找所需工具，默认使用 `python`。使用原项目证书的版本封装安装器时会查找本机的 NSIS 3.13，如未找到，会下载指定版本并校验压缩包的 SHA-256。必要时可用 `-SignTool`、`-MakeNsis`（仅限上文列出的原项目证书版本）、`-SevenZip` 和 `-Python` 指定可执行文件的完整路径。

1. 核对构建来源、提交、版本、摘要、发布者和时间戳。上文列出的自签名版本须核对原项目证书，使用 SignPath 的版本须核对 SignPath Foundation 和 Windows 信任链。脚本比较安装器与 ZIP 的内容，用临时资料检查安装、启动、同版切换与回退。
2. 指定 `-Publish` 后，脚本新建非公开草稿，上传安装器、完整 ZIP 和 SHA256SUMS.txt，回下载校验，并在本机为提交、草稿 ID 和三个附件摘要签名。它自动触发 [正式发布](https://github.com/vincent12233/WS-Nexus-Workbench/actions/workflows/publish-stable.yml)。如果上传失败，检查并处理遗留草稿，切勿从网页直接发布。
3. 等待发布任务成功，再核对 [Latest](https://github.com/vincent12233/WS-Nexus-Workbench/releases/latest)、下载链接和文件摘要。云端只验证签名和元数据，不执行草稿程序。仅当 main 未变、附件与签名一致且版本仍可用时，才设置 `draft=false`、`prerelease=false` 和 `make_latest=true`。普通推送仅检查发布规则，不会发布软件。

[标签保护规则](https://github.com/vincent12233/WS-Nexus-Workbench/settings/rules) 须在首次发布前建立，用于拦截非正式标签。GitHub 网页仍允许有写权限的人手动设置发布类型，请统一使用以上流程。可在仓库根目录执行 `./scripts/check-release-policy.ps1` 离线检查规则。

## 其他分发方式

本流程仅适用于 Windows x64 手动安装版。应用内更新和 macOS 公证需要各自的签名条件，不在此流程中发布。

## 独立更新工具和其他平台（不用于 GitHub 正式发布）

使用同一份经过审查的提交，核对 `next/Directory.Build.props`、`next/ui/package.json` 和 `next/Mac/Info.plist` 的产品版本。Windows 更新验证地址为 `vincent12233/WS-Nexus-Next`。原仓库发出的旧版本仍指向原仓库，首次切换需要备份后手动升级。

### Windows

准备 Windows 11 x64、Windows SDK、WebView2、.NET 10 SDK、Node.js 24、Python 3.11 或更高和 PowerShell 7.4 或更高版本。构建内置备用组件需 Go 1.27.5，或允许下载指定工具链的 Go 1.21 及以上版本。仅使用一键发布包进行签名时无需安装 Go。原生 Windows 打包使用 [windows-package.ps1](../scripts/windows-package.ps1)。不带签名参数时仅构建开发包，保留 `build/windows` 作为解压目录。在全新目录使用带参数命令进行正式签名。

1. 按[签名工具说明](../next/release/README.md)核对 Windows 个人证书库的代码签名证书、对应更新公钥的 RSA 私钥和 SignTool。不要把密钥、令牌或密码写进脚本和仓库。
2. 在签名机上使用受信任的代码签名证书和由证书服务商指定的 RFC 3161 地址。以下变量分别为 SDK SignTool 完整路径、公开的证书指纹和时间戳网址。
3. 将签名后的 ZIP 复制到单独的 Windows 11 验收机，完整解压并执行 `Check-Install.cmd`，保留返回码和报告。另行验证真实升级、开始菜单、WebView2、托盘和回退。新旧包的报告不可混用。

```powershell
./scripts/windows-package.ps1 -SignTool $SignTool -CodeThumbprint $CodeThumbprint -TimestampUrl $TimestampUrl
dotnet run --project next/release -c Release -- verify ./dist $ReportPath
```

检查报告和程序摘要相符后保留 `dist/WS-Nexus-<版本>-Windows-x64.zip` 与 `dist/update-next.json`。安装报告仅供内部验收，不放进面向用户的下载清单。

### macOS

使用两种架构的 Mac，安装 Xcode 命令行工具、.NET 10 SDK 和 Node.js 24。准备加入 Apple 开发者计划的发布者身份、Developer ID Application 证书与对应私钥，并按[Mac 发布说明](../next/Mac/README.md)在钥匙串中配置 notarytool。

```sh
bash scripts/macos-package.sh --official
```

脚本通过 `MAC_SIGN_IDENTITY` 和 `MAC_NOTARY_PROFILE` 指定钥匙串里的身份和配置名称。它为应用和 DMG 签名、请求 Apple 公证并装订票据，检查签名、挂载镜像和演示工作区。确认 Apple 芯片版与 Intel 版分别通过真正安装、启动、旧库读取、系统权限和退出测试。

## Windows 手动安装版 0.2.27（原仓库）

[正式版](https://github.com/vincent12233/WS-Nexus-Desktop/releases/tag/v0.2.27) 使用 [Windows 原生构建](https://github.com/vincent12233/WS-Nexus-Desktop/actions/runs/50123370456) 的 Release 输出。应用源码提交为 `be3722788fac88609fee4c8f87ad3b8da8a1ddb0`，GitHub 构建归档 SHA-256 为 `4b9ab5eb643ff75d18183f77430ccb38f8d744e1d20681ce4842c94f797bb099`。

主程序、Nexus.Windows.dll 和 Nexus.Core.dll 使用与仓库 `Assets/ReleaseSigner.cer` 匹配的项目自签名证书签名，使用 DigiCert RFC 3161 时间戳。签名后重新计算 `Nexus.files.sha256`，用 [NSIS 安装脚本](../scripts/windows-setup.nsi) 封装同一份目录并为安装器签名。安装器和 ZIP 解出的 533 个文件逐字节一致。签名后在 Windows 11 x64 上完成隔离安装、启动、同版切换与回退，清单 SHA-256 为 `A7C3D14B413AF7A286225E6CE992994D66B3B6A09A13E02A84CE6AD10602C13E`。

此版仅供 GitHub 手动下载安装。证书不具备公共信任链，时间戳不改变发布者信任状态。未生成 `update-next.json`，未变更客户端的更新源、签名验证或系统信任设置。
