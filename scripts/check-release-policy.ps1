#requires -Version 7.4
# Offline checks only. No token, persisted key, tag or release.
# Surface the failing offline check in the Actions summary even without a log download.
trap {
    if ($env:GITHUB_ACTIONS -eq 'true') {
        $detail = "$($_.Exception.Message) $($_.ScriptStackTrace)" -replace '%','%25' -replace "`r?`n",' | '
        Write-Host "::error title=Release policy check failed::$detail"
    }
    break
}
. "$PSScriptRoot/stable-release.ps1"

function Assert-Blocked([scriptblock]$action) {
    try { & $action } catch { return }
    throw "未拦截 $action"
}

. "$PSScriptRoot/signpath/verify.ps1"
foreach ($config in 'windows-binaries','windows-setup') {
    $expected = if ($config -eq 'windows-binaries') { $projectBinaries } else { 'Setup.exe' }
    [xml]$xml = Get-Content "$PSScriptRoot/signpath/$config.xml" -Raw
    $set = $xml.'artifact-configuration'.'zip-file'.'pe-file-set'
    if ($set.'product-name' -cne 'WS Nexus' -or $set.'product-version' -cne '${version}' -or
        (Compare-Object @($expected) @($set.include.path) -CaseSensitive) -or
        $null -eq $set.'for-each'.'authenticode-sign') {
        throw "Invalid signing configuration: $config"
    }
}
function New-SignerExample {
    $signer = [pscustomobject]@{ Subject='CN=SignPath Foundation'; Issuer='CN=Issuer' }
    $signer | Add-Member -MemberType ScriptMethod -Name GetNameInfo -Value { $this.Subject.Substring(3) }
    return @{ Status='Valid'; SignatureType='Authenticode'; TimeStamperCertificate=$true; SignerCertificate=$signer }
}
Assert-FoundationSigner (New-SignerExample)
foreach ($status in 'NotSigned','NotTrusted','UnknownError','HashMismatch') {
    $example = New-SignerExample
    $example.Status = $status
    Assert-Blocked { Assert-FoundationSigner $example }
}
$example = New-SignerExample
$example.TimeStamperCertificate = $null
Assert-Blocked { Assert-FoundationSigner $example }
$example = New-SignerExample
$example.SignerCertificate.Subject = 'CN=Another publisher'
Assert-Blocked { Assert-FoundationSigner $example }
$example = New-SignerExample
$example.SignerCertificate.Issuer = $example.SignerCertificate.Subject
Assert-Blocked { Assert-FoundationSigner $example }

. "$PSScriptRoot/windows-installer.ps1"
$projectVersions = '0.2.29','0.2.30','0.2.32','0.2.33','0.2.35','0.2.36','0.2.37','0.2.38','0.2.39','0.2.40','0.3.1','0.3.2','0.3.3','0.3.4','0.4.0','0.4.1'
foreach ($allowed in $projectVersions) {
    if ((Get-ReleaseArtifactName $allowed) -cne 'Build-Windows-X64') { throw "项目证书构建来源错误 $allowed" }
}
$invalid36 = '0.2.036','v0.2.36','0.2.36.0','0.2.36-rc.1','0.2.36-preview','0.2.36-test','0.2.36-dev','0.2.36+build',"0.2.36`n"
$invalid37 = '0.2.037','v0.2.37','0.2.37.0','0.2.37-rc.1','0.2.37-preview','0.2.37-test','0.2.37-dev','0.2.37+build',"0.2.37`n"
$invalid38 = '0.2.038','v0.2.38','0.2.38.0','0.2.38-rc.1','0.2.38-preview','0.2.38-test','0.2.38-dev','0.2.38+build',"0.2.38`n"
$invalid39 = '0.2.039','v0.2.39','0.2.39.0','0.2.39-rc.1','0.2.39-preview','0.2.39-test','0.2.39-dev','0.2.39+build',"0.2.39`n"
$invalid40 = '0.2.040','v0.2.40','0.2.40.0','0.2.40-rc.1','0.2.40-preview','0.2.40-test','0.2.40-dev','0.2.40+build',"0.2.40`n"
$invalid031 = '0.3.01','v0.3.1','0.3.1.0','0.3.1-rc.1','0.3.1-preview','0.3.1-test','0.3.1-dev','0.3.1+build',"0.3.1`n"
$invalid032 = '0.3.02','v0.3.2','0.3.2.0','0.3.2-rc.1','0.3.2-preview','0.3.2-test','0.3.2-dev','0.3.2+build',"0.3.2`n"
$invalid033 = '0.3.03','v0.3.3','0.3.3.0','0.3.3-rc.1','0.3.3-preview','0.3.3-test','0.3.3-dev','0.3.3+build',"0.3.3`n"
$invalid034 = '0.3.04','v0.3.4','0.3.4.0','0.3.4-rc.1','0.3.4-preview','0.3.4-test','0.3.4-dev','0.3.4+build',"0.3.4`n"
$invalid040 = '0.04.0','0.4.00','v0.4.0','0.4.0.0','0.4.0-rc.1','0.4.0-preview','0.4.0-test','0.4.0-dev','0.4.0+build',"0.4.0`n"
$invalid041 = '0.04.1','0.4.01','v0.4.1','0.4.1.0','0.4.1-rc.1','0.4.1-preview','0.4.1-test','0.4.1-dev','0.4.1+build',"0.4.1`n"
foreach ($bad in $invalid36 + $invalid37 + $invalid38 + $invalid39 + $invalid40 + $invalid031 + $invalid032 + $invalid033 + $invalid034 + $invalid040 + $invalid041) {
    Assert-Blocked { Assert-NewVersion $bad 'v0.2.35' }
    if ((Get-ReleaseArtifactName $bad) -cne 'Signed-Windows-X64') { throw "错误允许项目签名 $bad" }
}
foreach ($other in '0.2.28','0.2.31','0.2.34','0.2.41','0.3.0','0.3.5','0.3.6','0.4.2','0.4.00','0.40.0','0.3.40','0.3.10','0.3.20','0.3.30','0.2.400','0.2.40-rc','0.2.390','0.2.39-rc','0.2.380','0.2.38-rc','0.2.370','0.2.37-rc','0.2.360','0.2.350','0.2.035','v0.2.35','0.2.35-rc','0.2.35+build',"0.2.35`n",'0.2.29-rc','0.2.290','0.2.300','0.2.030','v0.2.30','0.2.30-rc','0.2.30+build',"0.2.30`n",
    '0.2.320','0.2.032','v0.2.32','0.2.32-rc','0.2.32+build',"0.2.32`n",
    '0.2.330','0.2.033','v0.2.33','0.2.33-rc','0.2.33+build',"0.2.33`n",'1.0.0') {
    if ((Get-ReleaseArtifactName $other) -cne 'Signed-Windows-X64') { throw "错误允许项目签名 $other" }
}
$local = @{ Status='NotTrusted'; SignatureType='Authenticode'; SignerCertificate=$pin; TimeStamperCertificate=$true }
Assert-LocalReleaseSigner $local $pin
foreach ($status in 'HashMismatch','NotSigned','NotSupportedFileFormat') {
    $badLocal = $local.Clone()
    $badLocal.Status = $status
    Assert-Blocked { Assert-LocalReleaseSigner $badLocal $pin }
}
$badLocal = $local.Clone()
$badLocal.SignerCertificate = @{ Thumbprint='0000' }
Assert-Blocked { Assert-LocalReleaseSigner $badLocal $pin }
$badLocal = $local.Clone()
$badLocal.TimeStamperCertificate = $null
Assert-Blocked { Assert-LocalReleaseSigner $badLocal $pin }
foreach ($other in '0.2.31','0.2.34','0.2.41','0.3.0','0.3.5','0.3.6','0.4.2','0.4.00','0.40.0','0.3.40','0.3.10','0.3.20','0.3.30','0.2.400','0.2.40-rc','0.2.390','0.2.39-rc','0.2.380','0.2.38-rc','0.2.370','0.2.37-rc','0.2.360','0.2.36-rc') {
    try {
        Set-LocalReleaseSignature 'missing' $other ('a'*40) 'missing' $pin
        throw "未拦截 $other 的项目签名。"
    } catch {
        if ($_.Exception.Message -cne '此版本不允许使用原项目证书签名。') { throw }
    }
}

$notes = Get-ReleaseDescription '0.2.30' ('a'*40)
foreach ($required in '归档列表','删除账号','历史消息保留','加密备份','沿用 0.2.29 的 v12','未知发布者','WS-Nexus-0.2.30-Windows-x64-Setup.exe') {
    if (!$notes.Contains($required)) { throw "0.2.30 发布说明缺失 $required" }
}
$notes32 = Get-ReleaseDescription '0.2.32' ('a'*40)
foreach ($required in 'WhatsApp 网页版','后台采集','AI 分析','多语言补档','私聊头像','不单独建档','群组监控','渠道建档',
    '加密备份','已有 v13 资料库无需迁移','升级至 v13','0.2.30 正式版和更早版本无法打开','项目自签名证书','未知发布者','WS-Nexus-0.2.32-Windows-x64-Setup.exe') {
    if (!$notes32.Contains($required)) { throw "0.2.32 发布说明缺失 $required" }
}
$notes33 = Get-ReleaseDescription '0.2.33' ('a'*40)
foreach ($required in '待回复','快捷回复','收件号码','不单独建档','加密备份','已有 v13 资料库无需迁移',
    '项目自签名证书','未知发布者','WS-Nexus-0.2.33-Windows-x64-Setup.exe') {
    if (!$notes33.Contains($required)) { throw "0.2.33 发布说明缺失 $required" }
}
$notes35 = Get-ReleaseDescription '0.2.35' ('a'*40)
foreach ($required in '当前页面','多账号','补收','完整号码','加密备份','已有 v13 资料库无需迁移',
    '项目自签名证书','未知发布者','WS-Nexus-0.2.35-Windows-x64-Setup.exe') {
    if (!$notes35.Contains($required)) { throw "0.2.35 发布说明缺失 $required" }
}
$notes36 = Get-ReleaseDescription '0.2.36' ('a'*40)
foreach ($required in '四栏总览','助理私聊','客服群聊','VIP 群聊','三方私聊','未读消息','仅在本机','允许逐条发送',
    '回车发送','Shift + 回车','引用原文','手机核对','补收','加密备份','已有 v13 资料库无需迁移',
    'Rollback.cmd','回退','项目自签名证书','未知发布者','WS-Nexus-0.2.36-Windows-x64-Setup.exe','SHA256SUMS.txt') {
    if (!$notes36.Contains($required)) { throw "0.2.36 发布说明缺失 $required" }
}
$notes37 = Get-ReleaseDescription '0.2.37' ('a'*40)
foreach ($required in '助理私聊','三方私聊','客服群聊','VIP 群聊','未读','回传','默认关闭','补收','客户主档','群组监控',
    '加密备份','已有 v13 资料库无需迁移','Rollback.cmd','回退','项目自签名证书','未知发布者',
    'WS-Nexus-0.2.37-Windows-x64-Setup.exe','SHA256SUMS.txt') {
    if (!$notes37.Contains($required)) { throw "0.2.37 发布说明缺失 $required" }
}
$notes38 = Get-ReleaseDescription '0.2.38' ('a'*40)
foreach ($required in 'Whatsmeow','扫码','电脑网络','无需 Docker','非官方','原收信账号','历史补收','群组监控','排除号码',
    '加密备份','已有 v13 资料库无需迁移','Rollback.cmd','项目自签名证书','未知发布者',
    'WS-Nexus-0.2.38-Windows-x64-Setup.exe','SHA256SUMS.txt') {
    if (!$notes38.Contains($required)) { throw "0.2.38 发布说明缺失 $required" }
}
$notes39 = Get-ReleaseDescription '0.2.39' ('a'*40)
foreach ($required in 'Whatsmeow','重新连接','电脑网络','无需 Docker','非官方','免扫码','自动恢复','群组监控','排除号码',
    '不恢复发送','加密备份','已有 v13 资料库无需迁移','Rollback.cmd','项目自签名证书','未知发布者',
    'WS-Nexus-0.2.39-Windows-x64-Setup.exe','SHA256SUMS.txt') {
    if (!$notes39.Contains($required)) { throw "0.2.39 发布说明缺失 $required" }
}
$notes40 = Get-ReleaseDescription '0.2.40' ('a'*40)
foreach ($required in '待回复','15 分钟','近 24 小时','核对手机','翻译','常用语','不发送','Whatsmeow','无需 Docker','非官方','排除号码',
    '加密备份','已有 v13 资料库无需迁移','Rollback.cmd','项目自签名证书','未知发布者',
    'WS-Nexus-0.2.40-Windows-x64-Setup.exe','SHA256SUMS.txt') {
    if (!$notes40.Contains($required)) { throw "0.2.40 发布说明缺失 $required" }
}
$notes031 = Get-ReleaseDescription '0.3.1' ('a'*40)
foreach ($required in 'Ant Design','自动重连','占用资料库','强制退出','重新扫码','待回复','15 分钟','近 24 小时','核对手机','常用语','翻译','不发送','连接自检','运行日志','不会上传',
    'Whatsmeow','无需 Docker','非官方','排除号码','加密备份','已有 v13 资料库无需迁移','Rollback.cmd','项目自签名证书','未知发布者',
    'WS-Nexus-0.3.1-Windows-x64-Setup.exe','SHA256SUMS.txt') {
    if (!$notes031.Contains($required)) { throw "0.3.1 发布说明缺失 $required" }
}
$notes032 = Get-ReleaseDescription '0.3.2' ('a'*40)
foreach ($required in '扫码登录 WhatsApp','归档','客服','VIP','手机已读','蓝勾','不会自动打开','加密备份','已有 v13 资料库无需迁移',
    'Rollback.cmd','项目自签名证书','未知发布者','WS-Nexus-0.3.2-Windows-x64-Setup.exe','SHA256SUMS.txt') {
    if (!$notes032.Contains($required)) { throw "0.3.2 发布说明缺失 $required" }
}
$notes033 = Get-ReleaseDescription '0.3.3' ('a'*40)
foreach ($required in '同步中心','私聊','客服群','VIP 群','补收','不会自动重发','手机已读','蓝勾','加密备份','已有 v13 资料库无需迁移',
    'Rollback.cmd','项目自签名证书','未知发布者','WS-Nexus-0.3.3-Windows-x64-Setup.exe','SHA256SUMS.txt') {
    if (!$notes033.Contains($required)) { throw "0.3.3 发布说明缺失 $required" }
}
$notes034 = Get-ReleaseDescription '0.3.4' ('a'*40)
foreach ($required in '客服群','VIP 群','待回复','归档','群头像','客户中心','加密备份','升级至 v14','v0.3.3 无法打开','Rollback.cmd',
    '项目自签名证书','未知发布者','WS-Nexus-0.3.4-Windows-x64-Setup.exe','SHA256SUMS.txt') {
    if (!$notes034.Contains($required)) { throw "0.3.4 发布说明缺失 $required" }
}
if ($notes034.Contains('已有 v13 资料库无需迁移') -or $notes034.Contains('SignPath') -or
    $notes033.Contains('SignPath') -or $notes032.Contains('SignPath') -or $notes031.Contains('SignPath') -or $notes40.Contains('SignPath') -or $notes39.Contains('SignPath') -or $notes38.Contains('SignPath') -or $notes37.Contains('SignPath') -or $notes37.Contains('三方私聊仅在本机') -or
    $notes36.Contains('SignPath') -or $notes35.Contains('SignPath') -or $notes.Contains('SignPath') -or $notes32.Contains('SignPath') -or $notes33.Contains('SignPath') -or
    !(Get-ReleaseDescription '0.2.29' ('a'*40)).Contains('边同步边回复') -or
    !(Get-ReleaseDescription '0.2.31' ('a'*40)).Contains('SignPath Foundation') -or
    !(Get-ReleaseDescription '0.2.34' ('a'*40)).Contains('SignPath Foundation') -or
    !(Get-ReleaseDescription '0.2.41' ('a'*40)).Contains('SignPath Foundation') -or
    !(Get-ReleaseDescription '0.3.0' ('a'*40)).Contains('SignPath Foundation') -or
    !(Get-ReleaseDescription '0.3.5' ('a'*40)).Contains('SignPath Foundation')) {
    throw '发布说明与版本或签名策略不符。'
}

$version = Get-StableVersion
$notes040 = Get-ReleaseDescription '0.4.0' ('a'*40)
foreach ($required in '统一收件箱','Web 管理','断线文字核对','v14','升级前的备份','项目自签名证书','未知发布者','WS-Nexus-0.4.0-Windows-x64-Setup.exe','SHA256SUMS.txt') {
    if (!$notes040.Contains($required)) { throw "0.4.0 发布说明缺失 $required" }
}
$notes041 = Get-ReleaseDescription '0.4.1' ('a'*40)
foreach ($required in '高清头像','唯一有效群','网页缓存','v15','升级前的备份','项目自签名证书','未知发布者','WS-Nexus-0.4.1-Windows-x64-Setup.exe','SHA256SUMS.txt') {
    if (!$notes041.Contains($required)) { throw "0.4.1 发布说明缺失 $required" }
}
if ($notes040.Contains('SignPath') -or $notes041.Contains('SignPath') -or !(Get-ReleaseDescription '0.4.2' ('a'*40)).Contains('SignPath Foundation')) {
    throw '项目证书例外不得扩展至其他版本。'
}
Assert-NewVersion '0.4.1' 'v0.4.0'
Assert-Blocked { Assert-NewVersion '0.4.1' 'v0.4.1' }
Assert-Blocked { Assert-NewVersion '0.4.1' 'v0.4.2' }
Assert-NewVersion '0.4.0' 'v0.3.5'
Assert-Blocked { Assert-NewVersion '0.4.0' 'v0.4.0' }
Assert-Blocked { Assert-NewVersion '0.4.0' 'v0.4.1' }
Assert-NewVersion '0.3.4' 'v0.3.3'
Assert-Blocked { Assert-NewVersion '0.3.4' 'v0.3.4' }
Assert-Blocked { Assert-NewVersion '0.3.4' 'v0.3.5' }
Assert-NewVersion '0.3.3' 'v0.3.2'
Assert-Blocked { Assert-NewVersion '0.3.3' 'v0.3.3' }
Assert-Blocked { Assert-NewVersion '0.3.3' 'v0.3.4' }
Assert-NewVersion '0.3.2' 'v0.3.1'
Assert-Blocked { Assert-NewVersion '0.3.2' 'v0.3.2' }
Assert-Blocked { Assert-NewVersion '0.3.2' 'v0.3.3' }
Assert-NewVersion '0.3.1' 'v0.2.39'
Assert-Blocked { Assert-NewVersion '0.3.1' 'v0.3.1' }
Assert-Blocked { Assert-NewVersion '0.3.1' 'v0.3.2' }
Assert-Blocked { Assert-NewVersion '0.3.1' 'v0.3.0-rc' }
Assert-NewVersion '0.2.40' 'v0.2.39'
Assert-Blocked { Assert-NewVersion '0.2.40' 'v0.2.40' }
Assert-Blocked { Assert-NewVersion '0.2.40' 'v0.2.41' }
Assert-Blocked { Assert-NewVersion '0.2.40' 'v0.2.39-rc' }
Assert-NewVersion '0.2.39' 'v0.2.38'
Assert-Blocked { Assert-NewVersion '0.2.39' 'v0.2.39' }
Assert-Blocked { Assert-NewVersion '0.2.39' 'v0.2.40' }
Assert-Blocked { Assert-NewVersion '0.2.39' 'v0.2.38-rc' }
Assert-NewVersion '0.2.38' 'v0.2.37'
Assert-Blocked { Assert-NewVersion '0.2.38' 'v0.2.38' }
Assert-Blocked { Assert-NewVersion '0.2.38' 'v0.2.39' }
Assert-Blocked { Assert-NewVersion '0.2.38' 'v0.2.37-rc' }
Assert-NewVersion '0.2.37' 'v0.2.36'
Assert-Blocked { Assert-NewVersion '0.2.37' 'v0.2.37' }
Assert-Blocked { Assert-NewVersion '0.2.37' 'v0.2.38' }
Assert-Blocked { Assert-NewVersion '0.2.37' 'v0.2.36-rc' }
Assert-NewVersion '0.2.36' 'v0.2.33'
Assert-NewVersion '0.2.36' 'v0.2.35'
Assert-Blocked { Assert-NewVersion '0.2.36' 'v0.2.36' }
Assert-Blocked { Assert-NewVersion '0.2.36' 'v0.2.37' }
Assert-Blocked { Assert-NewVersion '0.2.36' 'v0.2.35-rc' }
Assert-NewVersion '0.2.35' 'v0.2.33'
Assert-Blocked { Assert-NewVersion '0.2.35' 'v0.2.35' }
Assert-NewVersion '0.10.0' 'v0.9.10'
# Workbench starts without any release. Only a confirmed 404 may use the last Desktop version as the floor.
& {
    function Invoke-WebRequest { return $response }
    $response = @{ StatusCode=404; Content='' }
    if ((Get-LatestTag @{}) -cne 'v0.4.3') { throw '首次发布的版本下限错误。' }
    Assert-NewVersion '0.5.0' (Get-LatestTag @{})
    Assert-Blocked { Assert-NewVersion '0.4.3' (Get-LatestTag @{}) }
    $response = @{ StatusCode=200; Content='{"tag_name":"v0.5.0"}' }
    if ((Get-LatestTag @{}) -cne 'v0.5.0') { throw '未使用 Workbench Latest。' }
    Assert-Blocked { Assert-NewVersion '0.5.0' (Get-LatestTag @{}) }
    foreach ($status in 401,403,500) {
        $response = @{ StatusCode=$status; Content='' }
        Assert-Blocked { Get-LatestTag @{} }
    }
}
Assert-NewVersion '0.2.30' 'v0.2.29'
Assert-Blocked { Assert-NewVersion '0.2.30' 'v0.2.30' }
Assert-NewVersion '0.2.33' 'v0.2.32'
Assert-Blocked { Assert-NewVersion '0.2.33' 'v0.2.33' }
Assert-NewVersion '0.2.32' 'v0.2.30'
Assert-Blocked { Assert-NewVersion '0.2.32' 'v0.2.32' }
foreach ($bad in '0.2.27','0.2.26','0.2.28-rc.1','0.2.28-alpha','0.2.28-beta','0.2.28-test',
    '0.2.28-preview','0.2.28+build','0.2.28测试版','0.2.028','0.2.28.1','v0.2.28',"0.2.28`n") {
    Assert-Blocked { Assert-NewVersion $bad 'v0.2.27' }
}

foreach ($sample in '0.2.29','0.2.30','0.2.31','0.2.32','0.2.33','0.2.34','0.2.35','0.2.36','0.2.37','0.2.38','0.2.39','0.2.40','0.2.41','0.3.0','0.3.1','0.3.2','0.3.3','0.3.4','0.4.0','0.4.1','0.3.5',$version) {
    $plan = @{tag_name="v$sample"; name='WS Nexus'; target_commitish='a'*40; draft=$true; prerelease=$false}
    $draft = $plan.Clone()
    $draft.id = 123
    $stem = "WS-Nexus-$sample-Windows-x64"
    $draft.assets = foreach ($file in "$stem-Setup.exe","$stem.zip",'SHA256SUMS.txt') {
        @{ name=$file; size=10; state='uploaded'; digest='sha256:'+('a'*64) }
    }
    $proof = Get-ReleaseProof $plan $draft
    $expectedDomain = if ($sample -cin $projectVersions) { 'WS-Nexus-Desktop/stable/v1' } else { 'WS-Nexus-Desktop/stable/signpath/v2' }
    $head = [Text.Encoding]::UTF8.GetString($proof).Split("`n")
    if ($head[0] -cne $expectedDomain -or $head[1] -cne 'vincent12233/WS-Nexus-Workbench') { throw "发布签名版本或仓库错误 $sample" }
}
$key = [Security.Cryptography.RSA]::Create(2048)
$padding = [Security.Cryptography.RSASignaturePadding]::Pss
$request = [Security.Cryptography.X509Certificates.CertificateRequest]::new('CN=Memory', $key, 'SHA256', $padding)
$now = [DateTimeOffset]::UtcNow
$certificate = $request.CreateSelfSigned($now.AddMinutes(-1), $now.AddMinutes(5))
try {
    $sig = [Convert]::ToBase64String($key.SignData($proof, 'SHA256', $padding))
    Assert-ReleaseSignature $certificate $proof $sig
    Assert-Blocked { Assert-ReleaseSignature $pin $proof $sig }
    $draft.assets[0].digest = 'sha256:'+('b'*64)
    Assert-Blocked { Assert-ReleaseSignature $certificate (Get-ReleaseProof $plan $draft) $sig }
    $draft.prerelease = $true
    Assert-Blocked { Get-ReleaseProof $plan $draft }
    $draft.prerelease = $false
    $draft.assets[0].name = "$stem-test.exe"
    Assert-Blocked { Get-ReleaseProof $plan $draft }
    $draft.assets = $draft.assets[1..2]
    Assert-Blocked { Get-ReleaseProof $plan $draft }
} finally {
    $certificate.Dispose()
    $key.Dispose()
}
& "$PSScriptRoot/check-release-download.ps1"
& "$PSScriptRoot/check-publish-kit.ps1"
# Directory.Build.props has several property groups, so reading .PropertyGroup.Version
# returns more than one value. Every script must use the checked reader.
$direct = Get-ChildItem $PSScriptRoot -Recurse -Filter *.ps1 | Select-String -Pattern ('PropertyGroup' + '\.Version') |
    Where-Object { $_.Line -notmatch '^\s*#' }
if ($direct) { throw "请改用 Get-StableVersion 读取版本号 $($direct.Path)" }
& "$PSScriptRoot/check-verified-upgrade.ps1"
Write-Host "正式版发布规则检查通过，源码版本 $version。"
