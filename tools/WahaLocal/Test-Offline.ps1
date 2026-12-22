#requires -Version 5.1
# No Docker, network, filesystem writes, Windows account state, or clipboard access.
& {
    . "$PSScriptRoot/Start-WAHA.ps1"
    $fake = @{Owner='local-installation'; Key='test-only-no-real-key'}
    $digest = Get-WahaDigest $fake.Key
    if ($digest -cnotmatch '^sha512:[a-f0-9]{128}$') { throw 'Invalid digest format' }
    $state = @{ Item=$null; Volume=$null; Copies=0; Starts=0; Creates=0; Volumes=0; Server='29.0.0'; Image='sha256:fake-image'; Http=401 }
    $originalEnv = $env:WAHA_API_KEY
    $cpu = 'linux/amd64'
    $mockId = 'a' * 64
    try { Get-WahaIdentity '' $true; throw 'Missing keys accepted' }
    catch { if (!$_.Exception.Message.StartsWith('WS Nexus  ')) { throw } }
    function Get-WahaIdentity($Path,$Existing) { return $fake }
    function Assert-WahaPortFree { if ($state.Busy) { Stop-WahaLaunch 'port busy' } }
    function Get-WahaApiStatus { return $state.Http }
    function Start-Sleep([int]$Seconds) {}
    function Copy-WahaKey($Key) {
        if ($Key -cne $fake.Key) { throw 'Wrong key copied' }
        $state.Copies++
    }
    function Invoke-WahaDocker([string[]]$Arguments) {
        $argsText = $Arguments -join ' '
        if ($argsText.Contains($fake.Key) -or $argsText.Contains($digest)) { throw 'Key material was passed as a command-line argument' }
        switch ($argsText) {
            'info --format {{.OSType}}' { return 'linux' }
            'info --format {{.ServerVersion}}' { return $state.Server }
            'container ls --all --format {{.Names}}' { if ($state.Item) { return $Service }; return }
            "container ls --all --filter volume=$Volume --format {{.Names}}" {
                if ($state.Shared) { return 'unrelated-service' }
                if ($state.Item) { return $Service }; return
            }
            'volume ls --format {{.Name}}' { if ($state.Volume) { return $Volume }; return }
            "volume create --label $OwnerLabel=$($fake.Owner) $Volume" {
                if ($state.Volume) { throw 'Existing volume replaced' }
                $state.Volumes++
                $state.Volume = @{Name=$Volume;Driver='local';Options=$null;Labels=@{$OwnerLabel=$fake.Owner}}
                return $Volume
            }
            "volume inspect $Volume" { return (ConvertTo-Json -InputObject @($state.Volume) -Depth 6).Split([char]10) }
            "image inspect --format {{.Id}} $Image" { return $state.Image }
            "container start $mockId" {
                if ($state.Item.State.Running) { throw 'Running service restarted' }
                $state.Starts++
                $state.Item.State.Running = $true
                return $mockId
            }
            { $_ -ceq "container inspect $Service" -or $_ -ceq "container inspect $mockId" } {
                return (ConvertTo-Json -InputObject @($state.Item) -Depth 9).Split([char]10)
            }
            { $_.StartsWith('container create ') } {
                if ($state.Item) { throw 'Existing container replaced' }
                foreach ($required in @("--name $Service","--label $OwnerLabel=$($fake.Owner)","--platform $cpu",
                    '--publish 127.0.0.1:3000:3000/tcp',"--mount type=volume,source=$Volume,target=/app/.sessions",
                    '--env WHATSAPP_DEFAULT_ENGINE=GOWS','--env WAHA_DASHBOARD_ENABLED=false',
                    '--env WHATSAPP_SWAGGER_ENABLED=false','--env WAHA_PRINT_QR=false',
                    '--env WAHA_API_KEY','--log-driver=none','--restart=no')) {
                    if (!$argsText.Contains($required)) { throw "Missing $required" }
                }
                if ($Arguments[-1] -cnotmatch '^devlikeapro/waha:gows-2026\.11\.1@sha256:[0-9a-f]{64}$' -or
                    $env:WAHA_API_KEY -cne $digest) { throw 'Wrong image or digest' }
                if ($state.FailCreate) { Stop-WahaLaunch 'create failed' }
                $state.Creates++
                $ports = @{'3000/tcp'=@(@{HostIp='127.0.0.1';HostPort='3000'})}
                $state.Item = @{
                    Name="/$Service"; Id=$mockId; Image=$state.Image
                    State=@{Running=$false;Restarting=$false;Paused=$false}
                    Config=@{Labels=@{$OwnerLabel=$fake.Owner};Env=$Settings + "WAHA_API_KEY=$digest"}
                    HostConfig=@{PortBindings=$ports;LogConfig=@{Type='none'};NetworkMode='bridge'}
                    NetworkSettings=@{Ports=$ports}
                    Mounts=@(@{Type='volume';Name=$Volume;Destination='/app/.sessions';RW=$true})
                }
                return $mockId
            }
            default { throw 'Unexpected Docker operation' }
        }
    }

    function Test-Launch([string]$Name,[switch]$Reject) {
        $before = $state.Copies
        $blocked = $false
        try {
            $log = Start-WahaLocal 'fake-path' 6>&1 | Out-String
            if ($log.Contains($fake.Key) -or $log.Contains($digest)) { throw 'Leaked key in output' }
        } catch {
            if (!$Reject) { throw }
            if (!$_.Exception.Message.StartsWith('WS Nexus  ')) { throw }
            $blocked = $true
        }
        if ($blocked -ne $Reject.IsPresent -or $state.Copies -ne ($before + [int](!$blocked))) { throw "Unexpected result: $Name" }
        if ($env:WAHA_API_KEY -cne $originalEnv) { throw 'Environment not restored' }
    }

    $state.Server = '27.7.1'; Test-Launch old-engine -Reject
    $state.Server = '29.0.0'; $state.Busy = $true; Test-Launch busy-port -Reject
    if ($state.Volumes -or $state.Creates) { throw 'Created resources before validating host' }
    $state.Busy = $false; $state.FailCreate = $true; Test-Launch interrupted-download -Reject
    $state.FailCreate = $false; Test-Launch initial; Test-Launch running
    $state.Item.State.Running = $false; Test-Launch stopped
    if ($state.Creates -ne 1 -or $state.Starts -ne 2 -or $state.Volumes -ne 1) { throw 'Idempotency failure' }
    $state.Item.State.Running = $false
    $state.Volume.Labels[$OwnerLabel]='other'; Test-Launch foreign-volume -Reject
    $state.Volume.Labels[$OwnerLabel]=$fake.Owner; $state.Shared=$true; Test-Launch shared-volume -Reject
    $state.Shared=$false; $state.Item.Config.Labels[$OwnerLabel]='other'; Test-Launch foreign-container -Reject
    $state.Item.Config.Labels[$OwnerLabel]=$fake.Owner; $state.Item.Image='foreign'; Test-Launch image -Reject
    $state.Item.Image=$state.Image; $state.Item.HostConfig.PortBindings.'3000/tcp'[0].HostIp='0.0.0.0'
    Test-Launch public-bind -Reject
    $state.Item.HostConfig.PortBindings.'3000/tcp'[0].HostIp='127.0.0.1'
    $state.Item.Config.Env[-1]='WAHA_API_KEY=wrong'; Test-Launch wrong-key -Reject
    $state.Item.Config.Env[-1]="WAHA_API_KEY=$digest"
    $state.Item.Config.Env += 'WAHA_API_KEY_EXCLUDE_PATH=api'; Test-Launch auth-override -Reject
    if ($state.Starts -ne 2 -or $state.Copies -ne 3) { throw 'Unverified service used' }
    $state.Item.Config.Env=$Settings + "WAHA_API_KEY=$digest"
    $state.Item.State.Running=$true; $state.Http=0; Test-Launch not-ready -Reject
    $state.Http=200; Test-Launch unauthenticated -Reject
    $state.Http=302; Test-Launch redirect -Reject
    Write-Host 'PASS offline WAHA checks: local binding, secure settings, retry, reuse, ownership and refusal cases.'
}
