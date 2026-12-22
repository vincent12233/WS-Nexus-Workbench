#requires -Version 5.1
# WS Nexus optional local service. No session, history, or account calls here.
$ErrorActionPreference = 'Stop'
$Service = 'ws-nexus-waha-gows'
$Volume = 'ws-nexus-waha-gows-data'
$OwnerLabel = 'io.wsnexus.waha.owner'
$Image = 'devlikeapro/waha:gows-2026.11.1@sha256:21fe3a3be3f500764ab7705609ad045e147845726423e896a90f7ba4ca179b76'
$Settings = @(
    'WHATSAPP_DEFAULT_ENGINE=GOWS', 'WAHA_DASHBOARD_ENABLED=false',
    'WHATSAPP_SWAGGER_ENABLED=false', 'WAHA_PRINT_QR=false',
    'WAHA_LOG_LEVEL=error', 'WAHA_WORKER_ID=ws-nexus-waha'
)

function Stop-WahaLaunch([string]$Message) {
    throw [InvalidOperationException]::new("WS Nexus  $Message")
}

function Invoke-WahaDocker([string[]]$Arguments) {
    # Pin the local Windows named pipe. Never follow a remote Docker context.
    $ErrorActionPreference = 'Continue'
    $lines = & $Docker --host npipe:////./pipe/docker_engine @Arguments 2>$null
    if ($LASTEXITCODE -ne 0) {
        Stop-WahaLaunch "Docker 操作失败（$($Arguments[0]) $($Arguments[1])）。请确认 Docker Desktop 已启动且使用 Linux 容器、可下载官方镜像，端口 3000 未被占用。"
    }
    return $lines
}

function ConvertTo-WahaHex([byte[]]$Bytes) {
    return [BitConverter]::ToString($Bytes).Replace('-', '').ToLowerInvariant()
}

function Get-WahaDigest([string]$Key) {
    $hasher = [Security.Cryptography.SHA512]::Create()
    try { return 'sha512:' + (ConvertTo-WahaHex $hasher.ComputeHash([Text.Encoding]::ASCII.GetBytes($Key))) }
    finally { $hasher.Dispose() }
}

function Get-WahaIdentity([string]$Path, [bool]$Existing) {
    # The first 16 bytes identify this installation. Only the remaining 32 bytes are the key.
    Add-Type -AssemblyName System.Security
    $scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
    if ([IO.File]::Exists($Path)) {
        try {
            $bytes = [Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($Path), $null, $scope)
            if ($bytes.Length -ne 48) { throw 'Invalid credential file' }
        } catch { Stop-WahaLaunch '无法解密本机配置。请使用原 Windows 用户及原配置文件，切勿删除数据卷。' }
    } else {
        if ($Existing) { Stop-WahaLaunch '检测到同名容器或数据卷，但没有对应的本机密钥。请使用原 Windows 用户，不会接管或删除已有服务。' }
        $bytes = [byte[]]::new(48)
        $random = [Security.Cryptography.RandomNumberGenerator]::Create()
        try { $random.GetBytes($bytes) } finally { $random.Dispose() }
        $sealed = [Security.Cryptography.ProtectedData]::Protect($bytes, $null, $scope)
        $stream = [IO.File]::Open($Path, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
        try { $stream.Write($sealed, 0, $sealed.Length) } finally { $stream.Dispose() }
    }
    return @{ Owner = ConvertTo-WahaHex $bytes[0..15]; Key = ConvertTo-WahaHex $bytes[16..47] }
}

function Assert-WahaPortFree {
    # Open no listening socket. Docker itself performs the final exclusive bind.
    $ports = [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()
    if (@($ports | Where-Object { $_.Port -eq 3000 }).Count) {
        Stop-WahaLaunch '本机端口 3000 已被占用。请先核实该服务，启动器不会停止或替换它。'
    }
}

function Test-WahaBinding($Bindings) {
    if (!$Bindings -or @($Bindings.PSObject.Properties).Count -ne 1) { return $false }
    $mapping = @($Bindings.'3000/tcp')
    return $mapping.Count -eq 1 -and $mapping[0].HostIp -ceq '127.0.0.1' -and $mapping[0].HostPort -ceq '3000'
}

function Read-WahaObject([string]$Resource, [string]$Id) {
    # Docker emits a multi-line JSON array. Pass one string on Windows PowerShell 5.1.
    $json = (Invoke-WahaDocker @($Resource,'inspect',$Id)) -join [Environment]::NewLine
    $result = ConvertFrom-Json -InputObject $json
    return $result[0]
}

function Get-WahaContainer($Identity, [string]$Id) {
    $item = Read-WahaObject 'container' $Id
    $imageId = Invoke-WahaDocker @('image','inspect','--format','{{.Id}}',$Image)
    $mount = @($item.Mounts)
    if ($item.Name -cne "/$Service" -or $item.Id -cnotmatch '^[a-f0-9]{64}$' -or
        $item.Config.Labels.$OwnerLabel -cne $Identity.Owner -or
        !$imageId -or $item.Image -cne $imageId -or
        $mount.Count -ne 1 -or $mount[0].Type -cne 'volume' -or $mount[0].Name -cne $Volume -or
        $mount[0].Destination -cne '/app/.sessions' -or !$mount[0].RW -or
        $item.HostConfig.Privileged -or $item.HostConfig.PublishAllPorts -or
        $item.HostConfig.NetworkMode -notin 'bridge','default' -or
        $item.HostConfig.LogConfig.Type -cne 'none' -or
        !(Test-WahaBinding $item.HostConfig.PortBindings) -or
        ($item.State.Running -and !(Test-WahaBinding $item.NetworkSettings.Ports))) {
        Stop-WahaLaunch '已有容器的归属、镜像、端口或挂载不符合预期，已停止。不会更改已有容器。'
    }
    foreach ($setting in ($Settings + ('WAHA_API_KEY=' + (Get-WahaDigest $Identity.Key)))) {
        $prefix = $setting.Split('=')[0] + '='
        $values = @($item.Config.Env | Where-Object { $_.StartsWith($prefix) })
        if ($values.Count -ne 1 -or $values[0] -cne $setting) {
            Stop-WahaLaunch '已有服务的引擎、密钥或安全设置不符，请核对原始配置。'
        }
    }
    if ($item.Config.Env -cmatch '^(WAHA_API_KEY_PLAIN|WHATSAPP_API_KEY|WHATSAPP_API_KEY_EXCLUDE_PATH|WAHA_API_KEY_EXCLUDE_PATH|WAHA_NO_API_KEY)=.+') {
        Stop-WahaLaunch '已有容器具有额外的认证配置，请核对原始设置。'
    }
    return $item
}

function Get-WahaApiStatus {
    # An anonymous request must be rejected. Never send a key to a probe.
    $probe = [Net.HttpWebRequest]::Create('http://127.0.0.1:3000/api/server/version')
    $probe.Proxy = $null
    $probe.AllowAutoRedirect = $false
    $probe.Timeout = 1500
    try { $response = $probe.GetResponse() }
    catch [Net.WebException] { $response = $_.Exception.Response }
    if (!$response) { return 0 }
    try { return [int]$response.StatusCode }
    finally { $response.Dispose() }
}

function Wait-WahaApi {
    for ($n = 0; $n -lt 45; $n++) {
        $status = Get-WahaApiStatus
        if ($status -eq 401) { return }
        if ($status) { Stop-WahaLaunch '本机接口未按预期拒绝匿名访问，请检查服务配置。未复制密钥。' }
        Start-Sleep -Seconds 1
    }
    Stop-WahaLaunch '接口仍未就绪。请在 Docker Desktop 查看容器状态，再双击启动器重试。'
}

function Start-WahaLocal([string]$Path) {
    Write-Host '正在检查 Docker Desktop 和已有服务…'
    $os = Invoke-WahaDocker @('info','--format','{{.OSType}}')
    if ($os -cne 'linux') { Stop-WahaLaunch '请先将 Docker Desktop 切换为 Linux 容器。' }
    # Older releases can expose localhost-published ports on the same L2 segment.
    $version = Invoke-WahaDocker @('info','--format','{{.ServerVersion}}')
    if ($version -notmatch '^([0-9]+)\.' -or [int]$Matches[1] -lt 28) {
        Stop-WahaLaunch '为确保端口仅限本机，请升级 Docker Desktop 至 Docker Engine 28 或以上。'
    }
    $existing = @(Invoke-WahaDocker @('container','ls','--all','--format','{{.Names}}')) -ccontains $Service
    $hasVolume = @(Invoke-WahaDocker @('volume','ls','--format','{{.Name}}')) -ccontains $Volume
    if ($existing -and !$hasVolume) { Stop-WahaLaunch '已有容器缺少对应数据卷，不会自动重建。' }
    if (!$existing) { Assert-WahaPortFree }
    $identity = Get-WahaIdentity $Path ($existing -or $hasVolume)
    $label = "$OwnerLabel=$($identity.Owner)"
    if (!$hasVolume) {
        $null = Invoke-WahaDocker @('volume','create','--label',$label,$Volume)
    }
    $vol = Read-WahaObject 'volume' $Volume
    $others = @(Invoke-WahaDocker @('container','ls','--all','--filter',"volume=$Volume",'--format','{{.Names}}') |
        Where-Object { $_ -cne $Service })
    if ($vol.Name -cne $Volume -or $vol.Labels.$OwnerLabel -cne $identity.Owner -or
        $vol.Driver -cne 'local' -or ($vol.Options -and @($vol.Options.PSObject.Properties).Count) -or $others.Count) {
        Stop-WahaLaunch '同名数据卷归属不符或被其他容器使用。未启动服务。'
    }
    $id = $Service
    if (!$existing) {
        Write-Host '正在准备官方 WAHA GOWS 2026.11.1。首次下载约 757 MB，请等待…'
        $options = @('container','create','--name',$Service,'--label',$label,
            '--platform','linux/amd64','--pull=missing','--log-driver=none','--restart=no',
            '--publish','127.0.0.1:3000:3000/tcp','--mount',"type=volume,source=$Volume,target=/app/.sessions")
        foreach ($setting in $Settings) { $options += @('--env',$setting) }
        # Docker gets only a SHA-512 digest. Never place a key on the command line.
        $previous = $env:WAHA_API_KEY
        try {
            $env:WAHA_API_KEY = Get-WahaDigest $identity.Key
            $id = Invoke-WahaDocker ($options + @('--env','WAHA_API_KEY',$Image))
        } finally { $env:WAHA_API_KEY = $previous }
        if ($id -cnotmatch '^[a-f0-9]{64}$') { Stop-WahaLaunch '未能确认新容器编号，请在 Docker Desktop 核对。' }
    }
    $item = Get-WahaContainer $identity $id
    if (!$item.State.Running) {
        Assert-WahaPortFree
        $null = Invoke-WahaDocker @('container','start',$item.Id)
    }
    Wait-WahaApi
    $verified = Get-WahaContainer $identity $item.Id
    if (!$verified.State.Running -or $verified.State.Paused -or $verified.State.Restarting) {
        Stop-WahaLaunch '容器未稳定运行，请在 Docker Desktop 检查状态。'
    }
    Write-Host 'WAHA GOWS 已就绪。仅本机 127.0.0.1，端口 3000。每个号码请使用单独的固定会话名。'
    Copy-WahaKey $identity.Key
}

function Copy-WahaKey([string]$Key) {
    $choice = Read-Host '如需在 WS Nexus 填写 API 密钥，输入 C 后按回车复制。直接回车退出'
    if ($choice -ne 'C') { return }
    Add-Type -AssemblyName System.Windows.Forms
    $data = [Windows.Forms.DataObject]::new()
    $data.SetText($Key)
    $data.SetData('ExcludeClipboardContentFromMonitorProcessing', $false, [IO.MemoryStream]::new([byte[]](1,0,0,0)))
    [Windows.Forms.Clipboard]::SetDataObject($data, $true)
    try { $null = Read-Host '已复制。仅粘贴到本机 WS Nexus，完成后在这里按回车清除' }
    finally { if ([Windows.Forms.Clipboard]::GetText() -ceq $Key) { [Windows.Forms.Clipboard]::Clear() } }
}

if ($MyInvocation.InvocationName -ne '.') {
    try {
        $Docker = Join-Path $env:ProgramFiles 'Docker\Docker\resources\bin\docker.exe'
        if (!(Test-Path -LiteralPath $Docker -PathType Leaf)) { $Docker = (Get-Command docker.exe -CommandType Application -ErrorAction SilentlyContinue).Source }
        if (!$Docker) { Stop-WahaLaunch '未找到 Docker Desktop，请先安装并启动它。' }
        $dir = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'WSNexus-WAHA'
        $null = [IO.Directory]::CreateDirectory($dir)
        $lock = [IO.File]::Open((Join-Path $dir 'launch.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
        try { Start-WahaLocal (Join-Path $dir 'local.dpapi') }
        finally { $lock.Dispose() }
    } catch {
        if ($_.Exception.Message.StartsWith('WS Nexus  ')) { Write-Host $_.Exception.Message -ForegroundColor Red }
        else { Write-Host '未能完成启动或复制。请检查是否已有启动窗口、本机权限及 Docker Desktop 状态。' -ForegroundColor Red }
        exit 1
    }
}
