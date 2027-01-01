#requires -Version 7.4
# Shared by the signing workstation and the main-only GitHub publisher.
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$ProgressPreference = 'SilentlyContinue'
$repo = 'vincent12233/WS-Nexus-Workbench'
# Last version of the original repository. WindowsReleaseProof.cs uses the same boundary.
$lastDesktopTag = 'v0.4.3'
$api = "https://api.github.com/repos/$repo"
$pin = [Security.Cryptography.X509Certificates.X509Certificate2]::new(
    (Resolve-Path "$PSScriptRoot/../Assets/ReleaseSigner.cer").Path)
$number = '(0|[1-9][0-9]{0,4})'
$stablePattern = "\A$number\.$number\.$number\z"

function Get-StableVersion {
    [xml]$props = Get-Content next/Directory.Build.props -Raw
    # Other property groups may exist. Only one may declare the product version.
    $version = @($props.SelectNodes('/Project/PropertyGroup/Version')).InnerText
    $lock = Get-Content next/ui/package-lock.json -Raw | ConvertFrom-Json -AsHashtable
    $plist = [xml](Get-Content next/Mac/Info.plist -Raw)
    $mac = $plist.SelectSingleNode("//key[text()='CFBundleShortVersionString']/following-sibling::string[1]").InnerText
    $versions = @($mac, $lock.version, $lock.packages[''].version,
        (Get-Content next/ui/package.json -Raw | ConvertFrom-Json).version)
    if (@($version).Count -ne 1 -or $version -cnotmatch $stablePattern -or @($versions -cne $version).Count) {
        throw '请统一 Windows、界面、锁文件和 Mac 的三段式正式版本号。'
    }
    return $version
}

function Assert-NewVersion([string]$version, [string]$latest) {
    if ($version -cnotmatch $stablePattern -or !$latest.StartsWith('v') -or
        $latest.Substring(1) -cnotmatch $stablePattern -or
        [version]$version -le [version]$latest.Substring(1)) {
        throw "只能发布高于 $latest 的新正式版。"
    }
}

# Only a confirmed 404 means that this repository has no release yet.
function Get-LatestTag($Headers) {
    $response = Invoke-WebRequest "$api/releases/latest" -Headers $Headers -SkipHttpErrorCheck
    if ($response.StatusCode -eq 200) { return ($response.Content | ConvertFrom-Json).tag_name }
    if ($response.StatusCode -eq 404) { return $lastDesktopTag }
    throw "无法核实 Latest，GitHub 返回 $($response.StatusCode)。"
}

# Only these exact versions use the original Windows signing workstation. All other releases
# must still supply a SignPath-signed archive and the matching release proof.
function Get-ReleaseArtifactName([string]$Version) {
    if (@('0.2.29','0.2.30','0.2.32','0.2.33','0.2.35','0.2.36','0.2.37','0.2.38','0.2.39','0.2.40','0.3.1','0.3.2','0.3.3','0.3.4','0.4.0','0.4.1').Contains($Version)) { return 'Build-Windows-X64' }
    return 'Signed-Windows-X64'
}

# Check the same provenance when generating the launcher and again before signing.
function Assert-ReleaseBuild($Artifact, $Run, [long]$ArtifactId, [string]$Commit, [string]$ExpectedName,
    [long]$BuildRunId, [string]$ArtifactDigest) {
    if ($Commit -cnotmatch '\A[0-9a-f]{40}\z' -or $Artifact.id -ne $ArtifactId -or
        $Artifact.name -cne $ExpectedName -or $Artifact.expired -or
        [DateTimeOffset]$Artifact.expires_at -le [DateTimeOffset]::UtcNow -or
        $Artifact.digest -cnotmatch '\Asha256:[0-9a-f]{64}\z' -or
        ($ArtifactDigest -and $Artifact.digest -cne $ArtifactDigest) -or
        $Artifact.workflow_run.head_sha -cne $Commit -or $Artifact.workflow_run.id -ne $Run.id -or
        $Run.id -lt 1 -or ($BuildRunId -and $Run.id -ne $BuildRunId) -or
        $Run.head_repository.full_name -cne $repo -or $Run.path -cne '.github/workflows/packages.yml' -or
        $Run.head_sha -cne $Commit -or $Run.head_branch -cne 'main' -or
        $Run.event -cne 'workflow_dispatch' -or $Run.conclusion -cne 'success') {
        throw '请核对 main 提交、成功构建的工作流编号、归档、有效期和 SHA-256。'
    }
}

function Get-ReleaseDescription([string]$version, [string]$commit) {
    $stem = "WS-Nexus-$version-Windows-x64"
    if ((Get-ReleaseArtifactName $version) -ceq 'Build-Windows-X64') {
        if ($version -ceq '0.4.1') {
            $changes = @(
                '助理私聊和三方私聊分别汇总。客服和 VIP 快捷登录默认接收全部群聊，既有连接保留原范围。改进断线补收和手机已读同步。'
                '已授权的账号可在后台更新高清头像。多群客户暂停登记，人工确认唯一有效群后保留原来源。群组监控区分已退群、已移除和原因未知。'
                '数据维护新增存储与性能，可估算并清理网页缓存。保留登录会话、聊天记录、草稿、附件和备份。'
                '适用于 Windows 11 x64（22621 或以上），需要 Microsoft Edge WebView2。安装前请保存加密备份和密码，从托盘完全退出旧版。'
                '首次解锁旧库会先保存加密副本，再升级到 v15。v0.4.0 及更早版本无法打开 v15，回退时请使用升级前的备份。'
            ) -join "`n`n"
        } elseif ($version -ceq '0.4.0') {
            $changes = @(
                '统一收件箱支持私聊、客服群和 VIP 群，保留四栏总览。切换账号不会自动打开首条消息。已选群接收不再等待归档核实。'
                '主直连按授权分批回传已读，可在同步中心开启断线文字核对。无法确认的消息仍需对照手机。扫码登录、客户头像大图和跟进视图已更新。'
                'Web 管理可选。先核对管理站点并确认配对，才会同步汇总状态和五项偏好。管理通道不上传聊天正文、客户资料或 WhatsApp 登录凭据。'
                '适用于 Windows 11 x64（22621 或以上），需要 Microsoft Edge WebView2。安装前请保留加密备份和密码，从托盘完全退出旧版。'
                '资料库沿用 v14。旧版无法识别同秒补收的群消息未读标记，回退时请使用升级前的备份。'
            ) -join "`n`n"
        } elseif ($version -ceq '0.3.4') {
            $changes = @(
                '消息工作台的「待回复」集中显示客服群和 VIP 群中提及本账号或引用本人消息的任务。认领、转交和完成只更新本地记录，不会自动发消息或标为已读。'
                '修复主直连首次选群、重连时可能一直停在「核对归档」的问题。收到同步密钥后重新核对，核对通过再处理授权群的消息和已读回执。若手机没有补发消息，请在同步中心核对。'
                '群聊和群监控优先显示已授权群的真实群头像，缺图时显示群组图标。客户中心支持点击头像放大、拖动和全屏查看。'
                '适用于 Windows 11 x64（22621 或以上），需要 Microsoft Edge WebView2。安装前请保存加密备份和密码，并从托盘完全退出旧版。首次解锁旧资料库会先保存加密副本，再升级至 v14。'
                'v0.3.3 无法打开升级后的资料库。完整解压包中的 Rollback.cmd 只支持有上一次安装记录且资料库结构相同的程序回退，不能将 v14 降级至 v13。请保留升级前的备份。'
            ) -join "`n`n"
        } elseif ($version -ceq '0.3.3') {
            $changes = @(
                '在「消息工作台 → 同步中心」按账号查看私聊、客服群和 VIP 群的连接、补收、发送待核对记录和手机已读状态。切换账号或查看状态不会自动打开首条会话。'
                '主设备直连在重连和核对已选群归档期间暂存部分来信，恢复后重新核实接收范围。开启自动恢复后，可重放本机加密暂存的实时文字，重复消息不增加未读。设备未提供的消息仍需在手机核对。'
                '发送中断后不会自动重发。主设备直连的普通文字可按原会话、消息编号、内容和有效回执核对。若状态仍不明，请先在手机确认发送结果。'
                '改进连续阅读和首次扫码后的手机已读同步。启用后，在前台手动打开会话并读到底，可对授权范围内能核实的可见来信提交已读，对方可能看到蓝勾。已提交不代表手机已更新。锁定或断线后请在「连接详情」重新启用已读同步。'
                '适用于 Windows 11 x64（22621 或以上），需要 Microsoft Edge WebView2。安装前请保存加密备份和密码，并从托盘完全退出旧版。已有 v13 资料库无需迁移。首次解锁旧库时会先保存加密副本，再升级至 v13。0.2.30 正式版和更早版本无法打开升级后的资料库。'
                '如需回退，请再次备份并完全退出，双击完整解压包内的 Rollback.cmd。仅在上一次安装有记录且资料库结构相同时可切回旧程序。回退不会降级资料库。'
            ) -join "`n`n"
        } elseif ($version -ceq '0.3.2') {
            $changes = @(
                '切换消息工作台、收件箱或账号时不会自动打开第一条会话。手动选择会话后再阅读，保留草稿和阅读位置。'
                '已授权的主设备直连账号首次配对可选「扫码登录 WhatsApp」，自动核对本人号码。快捷模式默认请求全部可用私聊和历史（含归档），开启后台接收、解锁后恢复、本次手动发送和手机已读同步。只接收部分私聊时请用手动设置。客服和 VIP 仍需选群。'
                '工作台在前台读到底后，向手机同步本次连接可核实的可见来信已读位置，对方可能看到蓝勾。锁定或断线后请在「在线连接」重新启用发送与已读同步。历史导入等无法核实的消息可能只在本机标为已读。'
                '改进私聊接收、客服及 VIP 群聊离线补收和群改名后的接收。开启自动恢复时，主连接会加密暂存已校验、待入库的实时文字批次。此项保护不含附件、历史分页或未送达设备的消息。'
                '设备直连和内置备用 Whatsmeow 均为非官方连接，使用电脑网络，无需 Docker。排除号码继续生效。历史、投递和回执以设备实际提供的信息为准，发现缺口请核对手机。'
                '适用于 Windows 11 x64（22621 或以上），需要 Microsoft Edge WebView2。安装前请保存加密备份和密码，并从托盘完全退出旧版。已有 v13 资料库无需迁移。首次解锁旧库时会先保存加密副本，再升级至 v13。0.2.30 正式版和更早版本无法打开升级后的资料库。'
                '如需回退，请再次备份并完全退出，双击完整解压包内的 Rollback.cmd。仅在上一次安装有记录且资料库结构相同时可切回旧程序。回退不会降级资料库。'
            ) -join "`n`n"
        } elseif ($version -ceq '0.3.1') {
            $changes = @(
                '界面改用开源组件 Ant Design 和 Tabler 图标，统一浅色、深色主题和侧栏菜单。账号管理和资料核对改为卡片，次要操作收进「更多操作」，状态按含义着色。'
                '接收更稳定。设备进程意外结束、网络或代理切换后自动重连，保留配对和授权。其他程序占用资料库或磁盘已满时保留未保存的消息，恢复后自动继续，并在顶栏下方说明原因。等待期间请勿强制退出，尚未保存的内容只在内存中。手机解除关联后仍需重新扫码。'
                '助理私聊和三方私聊新增「待回复」，等待最久的客户排在最前，满 15 分钟标为橙色。只计算近 24 小时已收到的私聊，发送失败或待确认的回复不算已回复。账号未连接时请先核对手机。'
                '新增「管理常用语」，可批量粘贴、复制到同一角色的其他账号，并支持客户姓名和助理名称占位。在私聊输入框输入 / 可查找常用语，按 Enter 只填入草稿，不发送。'
                '翻译回复草稿时按会话建议目标语言。保存译文前在本机对照数字、链接和邮箱，有差异时须人工核对。译文的语气、人名和含义仍需自行检查。'
                '「账号管理」新增「连接自检」和「导出运行日志」。运行日志只含时间、连接状态和错误代码，不含消息、姓名、号码或密钥，不会上传。'
                '设备直连和内置备用 Whatsmeow 均为非官方多设备连接，使用电脑网络，无需 Docker。原配对、接收范围、排除号码和发送授权规则不变。历史补收和回执取决于设备提供的信息，发现缺口请对照手机。'
                '适用于 Windows 11 x64（22621 或以上），需要 Microsoft Edge WebView2。安装前请保存加密备份和密码，并从托盘完全退出旧版。已有 v13 资料库无需迁移。首次解锁旧库时会先保存加密副本，再升级至 v13。0.2.30 正式版和更早版本无法打开升级后的资料库。'
                '如需回退，请再次备份并完全退出，双击完整解压包内的 Rollback.cmd。仅在上一次安装有记录且资料库结构相同时可切回旧程序。回退不会降级资料库。'
            ) -join "`n`n"
        } elseif ($version -ceq '0.2.40') {
            $changes = @(
                '四栏总览的助理私聊和三方私聊新增「待回复」，等待最久的客户排在最前，满 15 分钟标为橙色。工具栏显示总数和最久等待时间。设备直连、内置备用、WAHA 和网页登录的账号都计入，待关联号码也计入。只计算近 24 小时已收到的私聊，发送失败或待确认的回复不算已回复。账号未连接时请先核对手机。'
                '翻译回复草稿时按会话建议目标语言。保存译文或替换草稿前，在本机对照数字、链接和邮箱，有差异时须人工核对。译文的语气、人名和含义仍需自行检查。'
                '常用语超过三条时，可在私聊输入框输入 / 和关键词查找。列表打开时按 Enter 只填入草稿，不发送。'
                '设备直连和内置备用 Whatsmeow 均为非官方多设备连接，使用电脑网络，无需 Docker。原配对、接收范围、排除号码和发送授权规则不变。历史补收和回执取决于设备提供的信息，发现缺口请对照手机。'
                '适用于 Windows 11 x64（22621 或以上），需要 Microsoft Edge WebView2。安装前请保存加密备份和密码，并从托盘完全退出旧版。已有 v13 资料库无需迁移。首次解锁旧库时会先保存加密副本，再升级至 v13。0.2.30 正式版和更早版本无法打开升级后的资料库。'
                '如需回退，请再次备份并完全退出，双击完整解压包内的 Rollback.cmd。仅在上一次安装有记录且资料库结构相同时可切回旧程序。回退不会降级资料库。'
            ) -join "`n`n"
        } elseif ($version -ceq '0.2.39') {
            $changes = @(
                '消息工作台和群组监控可通过电脑网络重新连接 WhatsApp。设备直连和内置备用 Whatsmeow 均为非官方多设备连接，无需 Docker。请选用上次扫码的连接方式。配对有效时可免扫码恢复，手机解除关联后需重新扫码。'
                '助理和三方私聊按账号恢复接收。客服和 VIP 群聊重新核对群编号和群名，只接收已授权的群。群组监控按原范围恢复目录、名册和进退群监测。排除号码继续生效。历史补收和回执取决于设备提供的信息，发现缺口请对照手机。'
                '首次使用旧配对时请核对本人号码和接收范围。开启自动恢复后，下次解锁并联网时恢复后台同步，不恢复发送、自动已读回传或群管理权限。主动停止连接会取消自动恢复。'
                '适用于 Windows 11 x64（22621 或以上），需要 Microsoft Edge WebView2。安装前请保存加密备份和密码，并从托盘完全退出旧版。已有 v13 资料库无需迁移。首次解锁旧库时会先保存加密副本，再升级至 v13。0.2.30 正式版和更早版本无法打开升级后的资料库。'
                '如需回退，请再次备份并完全退出，双击完整解压包内的 Rollback.cmd。仅在上一次安装有记录且资料库结构相同时可切回旧程序。回退不会降级资料库。'
            ) -join "`n`n"
        } elseif ($version -ceq '0.2.38') {
            $changes = @(
                '消息工作台和群组监控可选择设备直连或内置备用 Whatsmeow。两种方式都使用电脑网络，在应用内扫码，无需 Docker 或单独启动服务。首次切换连接方式需要重新扫码。两种方式均采用非官方 WhatsApp 多设备实现，备用方式主要用于文字收发，附件等功能请使用设备直连。'
                '助理私聊和三方私聊可按授权接收多个账号的消息，回复使用原收信账号。客服群聊和 VIP 群聊按群选择接收范围。二维码轮换时自动更新。历史补收、未读状态和回执取决于设备提供的信息，发现缺口请对照手机。'
                '群组监控与客户建档共用排除号码设置。群成员的姓名与头像取决于平台可见性。工作台和客户列表搜索时保留输入焦点。'
                '适用于 Windows 11 x64（22621 或以上），需要 Microsoft Edge WebView2。安装前请保存加密备份和密码，并从托盘完全退出旧版。已有 v13 资料库无需迁移。首次解锁旧库时会先保存加密副本，再升级至 v13。0.2.30 正式版和更早版本无法打开升级后的资料库。'
                '如需回退，请再次备份并完全退出，双击完整解压包内的 Rollback.cmd。仅在上一次安装有记录且资料库结构相同时可切回旧程序。回退不会降级资料库。'
            ) -join "`n`n"
        } elseif ($version -ceq '0.2.37') {
            $changes = @(
                '消息工作台集中显示多个账号的助理私聊和三方私聊。选择会话后，回复使用原收信账号。请核对发送对象并按需授权逐条发送。客服群聊和 VIP 群聊继续按群授权。重连时会处理已接收且仍获授权的消息。发送结果不明时会保留草稿，请先在手机核对，避免重复发送。'
                '收到可核实的本人已读信号后，工作台会更新对应会话和未读角标。直连私聊的自动已读回传默认关闭，开启后仅在本次授权范围内处理前台实际可见的来信。设备和隐私设置会影响回执和断线补收，遇到历史缺口请对照手机。'
                '客户主档与业务管理共用客户资料。群组监控会保留正在查看的成员，遇到身份冲突时暂停显示相关客户资料。群成员姓名与头像取决于账号授权及平台可见性。'
                '适用于 Windows 11 x64（22621 或以上），需要 Microsoft Edge WebView2。安装前请保存加密备份和密码，并从托盘完全退出旧版。已有 v13 资料库无需迁移。首次解锁旧库时会先保存加密副本，再升级至 v13。0.2.30 正式版和更早版本无法打开升级后的资料库。'
                '如需回退，请再次备份并完全退出，双击完整解压包内的 Rollback.cmd。仅在上一次安装有记录且资料库结构相同时可切回旧程序。回退不会降级资料库。'
            ) -join "`n`n"
        } elseif ($version -ceq '0.2.36') {
            $changes = @(
                '消息工作台新增「四栏总览」，并排显示助理私聊、客服群聊、VIP 群聊和三方私聊。每栏可按账号筛选、搜索会话和查看未读消息。助理栏也计入待关联号码的未读来信。按 Alt + 1 至 Alt + 4 可切换到对应渠道。'
                '请留意发送快捷键的变化。连接时开启「允许逐条发送」后，在可发送的助理私聊或已授权群聊中，按回车发送，按 Shift + 回车换行。请先核对发件账号和接收对象。三方私聊仅在本机记录。'
                '发送前会重新核对引用原文。若原文已变化，请重新选择引用。上次发送结果未确认时，请先在手机核对，避免重复发送。断线后可按授权补收，能补回的内容取决于手机提供的历史记录。'
                '适用于 Windows 11 x64（22621 或以上），需要 Microsoft Edge WebView2。安装前请保存加密备份和密码，并从托盘完全退出旧版。已有 v13 资料库无需迁移。首次解锁旧库时会先保存加密副本，再升级至 v13。0.2.30 正式版和更早版本无法打开升级后的资料库。'
                '如需回退，请再次备份并完全退出，双击完整解压包内的 Rollback.cmd。仅在上一次安装有记录且资料库结构相同时可切回旧程序。回退不会降级资料库。'
            ) -join "`n`n"
        } elseif ($version -ceq '0.2.35') {
            $changes = @(
                '工作区顶部只显示当前页面，切换模块时自动更新。运行总览并排展示客户趋势与账号同步，桌面和手机工作台采用离线图标。'
                '优化 WhatsApp 多账号断线恢复。号码稍后确认时，可按授权补收仍在等待的私聊。同批号码映射冲突时暂停关联相关消息并提示核对，其他会话继续接收。同步期间号码等待超时或队列已满时提示缺口，手动翻页也会拦截争议消息。手机未回传的消息仍需人工核对。'
                '客户会话按完整号码关联。遇到同号档案已封存但尚未合并时，暂停自动补充头像、昵称和资料。'
                '适用于 Windows 11 x64（22621 或以上），需要 Microsoft Edge WebView2。请先保存加密备份并从托盘完全退出旧版。已有 v13 资料库无需迁移。首次解锁旧库时会先保存加密副本，再升级到 v13。0.2.30 正式版和更早版本无法打开升级后的资料库。'
            ) -join "`n`n"
        } elseif ($version -ceq '0.2.33') {
            $changes = @(
                '消息工作台按助理独立显示多个 WhatsApp 账号，切换时其他网页保持打开。解锁后分批恢复网页和已授权的后台接收。断线后自动尝试重连和补收，可用历史取决于手机和授权范围。'
                '未匹配号码仍可收发私聊，不单独建档。后续匹配客户中心已有档案后，自动关联会话并按授权补齐空白资料。'
                '「待回复」汇总已核对账号近 24 小时采集的未答私聊，等待满 15 分钟突出显示。点选可打开对应助理的聊天记录。'
                '快捷回复可填入空白草稿。工作台在线发送前再次核对发件账号和收件号码。同一账号在 5 分钟内向同一号码发送相同内容时，需额外确认。此保护不适用于直接在 WhatsApp 网页或手机上的发送操作。'
                '适用于 Windows 11 x64（22621 或以上），需要 Microsoft Edge WebView2。安装前请先保存加密备份并从托盘完全退出旧版。已有 v13 资料库无需迁移。首次解锁旧库时将先保存加密副本，再升级至 v13。0.2.30 正式版和更早版本无法打开升级后的资料库。'
            ) -join "`n`n"
        } elseif ($version -ceq '0.2.32') {
            $changes = @(
                '消息工作台支持双通道。可在内嵌 WhatsApp 网页版切换助理账号并正常聊天。要同步会话，请用同一号码单独开启后台采集。选择「全部可用私聊」可同时接收未匹配号码的消息。'
                '授权后可自动采集私聊头像。未匹配的头像随会话加密保存，不单独建档。后续匹配客户中心时只补空头像。群组监控可补查已核实成员的姓名和头像，按各群设置的渠道建档，也可为渠道为空的群指定默认值。头像和姓名受对方隐私设置限制。'
                '自动化中心可授权 AI 分析来信、建议回复、安排跟进及多语言补档。建议回复由你核对后发送。使用在线模型会向所选服务商提交授权范围内的原文，可能产生费用。'
                '适用于 Windows 11 x64（22621 或以上），需要 Microsoft Edge WebView2。升级前请先做加密备份并从托盘完全退出旧版。已有 v13 资料库无需迁移。首次解锁 v12 或更早的资料库时会先保存加密副本，再升级至 v13。0.2.30 正式版和更早版本无法打开升级后的资料库，请保留升级前的副本。'
            ) -join "`n`n"
        } elseif ($version -ceq '0.2.30') {
            $changes = "助理已授权接收包含归档会话的 WhatsApp 私聊时，即使归档列表暂时无法核对，仍可接收授权范围内、号码明确的普通私聊，并按授权逐条回复。已标记为归档的会话、通讯录和头像仍需等待核对。`n`n「账号管理」支持删除账号。删除后停止收发，程序会尝试清理本机配对。客户资料和历史消息保留，已删除账号的会话仅供查看。`n`n适用于 Windows 11 x64（22621 或以上），需要 Microsoft Edge WebView2。请先做加密备份并从托盘完全退出旧版。0.2.30 沿用 0.2.29 的 v12 资料库格式。从 0.2.28 或更早版本升级时，首次解锁会将旧库升级至 v12，升级后这些旧版无法打开资料库。"
        } else {
            $changes = "消息工作台支持登录 WhatsApp 后边同步边回复。未匹配的私聊可收发消息和附件，匹配后关联客户中心已有档案，并按授权补空。适用于 Windows 11 x64（22621 或以上），需要 Microsoft Edge WebView2。请先备份资料并从托盘完全退出旧版。首次解锁会升级至 v12，旧版无法打开升级后的资料库。"
        }
        return "$changes`n`n下载 $stem-Setup.exe，核对 SHA256SUMS.txt 和数字签名后安装。也可完整解压 ZIP，运行 Install.cmd。本版使用原项目自签名证书并附时间戳，Windows 可能提示未知发布者。请保留系统保护设置，无需导入证书。`n`n[签名说明](https://github.com/$repo/blob/$commit/docs/CODE_SIGNING.md) · [隐私政策](https://github.com/$repo/blob/$commit/docs/PRIVACY.md)"
    }
    $changes = 'WS Nexus 客户工作台支持消息、群组和客户资料管理。'
    if ($version -ceq '0.5.0') {
        $changes = @(
            '消息工作台统一使用内置聊天。助理、三方、客服和 VIP 账号在应用内扫码，可同时在线接收，切换账号时保留各自的会话和草稿。0.4.3 在 Chrome 里的登录不能沿用，可能需要重新扫码。'
            '助理私聊支持文字、引用和经授权的附件。三方私聊支持逐条确认的文字和引用回复，客服群和 VIP 群还可按群单独授权发送附件。发送中断后不会自动重发，请先核对手机。双语翻译在本机离线处理。'
            '首次解锁旧资料库会先保存加密副本，再升级至 v17。0.4.3 及更早版本无法打开 v17，Rollback.cmd 也不能降级资料库。升级前请另存加密备份和密码。'
            '从本版起改由 WS-Nexus-Workbench 仓库发布。0.4.3 及更早版本无法在应用内获取本版，请手动下载安装。自建企业后台请先升级后台，再挂载本版。'
        ) -join "`n`n"
    }
    return "$changes`n`n适用于 Windows 11 x64（22621 或以上），需要 Microsoft Edge WebView2。请备份资料并完全退出旧版，下载 $stem-Setup.exe，核对 SHA256SUMS.txt 和数字签名后安装。也可完整解压 ZIP，运行 Install.cmd。`n`n[Code signing policy](https://github.com/$repo/blob/$commit/docs/CODE_SIGNING.md) · [隐私政策](https://github.com/$repo/blob/$commit/docs/PRIVACY.md)`n`nFree code signing provided by [SignPath.io](https://about.signpath.io/), certificate by [SignPath Foundation](https://signpath.org/)"
}

function Get-ReleasePlan([string]$commit) {
    $version = Get-StableVersion
    $main = Invoke-RestMethod "$api/branches/main" -Headers $headers
    if ($commit -cnotmatch '\A[0-9a-f]{40}\z' -or $main.commit.sha -cne $commit) { throw '请使用最新 main。' }
    Assert-NewVersion $version (Get-LatestTag $headers)
    $tag = "v$version"
    $existing = Invoke-WebRequest "$api/git/ref/tags/$tag" -Headers $headers -SkipHttpErrorCheck
    if ($existing.StatusCode -ne 404) { throw "标签 $tag 已存在或无法核实，禁止覆盖。" }
    return @{
        tag_name = $tag
        target_commitish = $commit
        name = "WS Nexus $version 正式版 · Windows x64"
        body = Get-ReleaseDescription $version $commit
        draft = $true
        prerelease = $false
    }
}

function Get-ReleaseProof($plan, $draft) {
    foreach ($key in $plan.Keys) {
        if ($draft.$key -cne $plan[$key]) { throw "草稿字段不符 $key" }
    }
    $stem = 'WS-Nexus-' + $plan.tag_name.Substring(1) + '-Windows-x64'
    $names = @("$stem-Setup.exe", "$stem.zip", 'SHA256SUMS.txt')
    if ($draft.assets.Count -ne $names.Count) { throw '发布附件数量错误。' }
    $domain = if ((Get-ReleaseArtifactName $plan.tag_name.Substring(1)) -ceq 'Build-Windows-X64') {
        'WS-Nexus-Desktop/stable/v1'
    } else { 'WS-Nexus-Desktop/stable/signpath/v2' }
    $lines = @($domain, $repo, $draft.id, $plan.tag_name, $plan.target_commitish)
    foreach ($name in $names) {
        $items = @($draft.assets | Where-Object { $_.name -ceq $name })
        if ($items.Count -ne 1 -or $items[0].state -cne 'uploaded' -or
            $items[0].digest -cnotmatch '\Asha256:[0-9a-f]{64}\z' -or $items[0].size -le 0) {
            throw "正式版附件缺失或异常 $name"
        }
        $lines += "$name $($items[0].digest)"
    }
    return ,([Text.Encoding]::UTF8.GetBytes($lines -join "`n"))
}

function Assert-ReleaseSignature($certificate, [byte[]]$proof, [string]$signature) {
    $key = [Security.Cryptography.X509Certificates.RSACertificateExtensions]::GetRSAPublicKey($certificate)
    try {
        if (!$key.VerifyData($proof, [Convert]::FromBase64String($signature), 'SHA256',
                [Security.Cryptography.RSASignaturePadding]::Pss)) { throw '发布授权签名无效。' }
    } finally { $key.Dispose() }
}
