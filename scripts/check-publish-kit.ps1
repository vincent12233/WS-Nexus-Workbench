#requires -Version 7.4
# Offline fixtures. Run only the isolated process check, never the launcher, GitHub or signing.
& {
    . "$PSScriptRoot/stable-release.ps1"
    . "$PSScriptRoot/windows-release-tools.ps1"
    . "$PSScriptRoot/windows-installer.ps1"
    function Reject([scriptblock]$Check) {
        try { & $Check } catch { return }
        throw "Unexpectedly accepted $Check"
    }
    $sha = 'a' * 40
    $digest = 'sha256:' + ('b' * 64)
    $item = @{id=17000000001L; name='Build-Windows-X64'; expired=$false; expires_at=[DateTimeOffset]::UtcNow.AddDays(1)
        digest=$digest; workflow_run=@{id=51000000001L; head_sha=$sha}}
    $job = @{id=51000000001L; head_repository=@{full_name=$repo}; path='.github/workflows/packages.yml'
        head_sha=$sha; head_branch='main'; event='workflow_dispatch'; conclusion='success'}
    function Verify { Assert-ReleaseBuild $item $job 17000000001 $sha 'Build-Windows-X64' 51000000001 $digest }
    Verify
    Assert-ReleaseBuild $item $job 17000000001 $sha 'Build-Windows-X64'
    foreach ($field in 'digest','name','id','expired','expires_at') {
        $saved = $item[$field]
        $item[$field] = @{digest='sha256:'+('c'*64); name='other'; id=43; expired=$true; expires_at=[DateTimeOffset]::UtcNow.AddHours(-1)}[$field]
        Reject { Verify }
        $item[$field] = $saved
    }
    foreach ($field in 'head_sha','head_branch','event','path','conclusion') {
        $saved = $job[$field]
        $job[$field] = 'other'
        Reject { Verify }
        $job[$field] = $saved
    }
    $job.id = $item.workflow_run.id = 51000000002L
    Reject { Verify }
    $job.id = $item.workflow_run.id = 51000000001L
    Verify
    # Inspect the generated launcher including the exact PowerShell command boundaries.
    $fields = @{
        VERSION = '0.2.40'; COMMIT = $sha; ARTIFACT = $item.id; RUN = $job.id; DIGEST = $digest
        EXPIRES = '2030-01-01 00:00:00'; THUMBPRINT = $pin.Thumbprint
        CERTSHA = $pin.GetCertHashString([Security.Cryptography.HashAlgorithmName]::SHA256)
    }
    $cmd = Get-PublishLauncher $fields
    $lines = $cmd.Split("`r`n")
    if ($cmd -cmatch '(?<!\r)\n|\r(?!\n)|[^\x00-\x7f]|@[A-Z]+@' -or $cmd -match 'Stop-Process|taskkill|if errorlevel' -or
        $lines -cnotcontains 'set "ERRORLEVEL="' -or $lines -cnotcontains ('set "EXPECTED=' + $sha + '"') -or
        $lines -cnotcontains 'if not "%ACTUAL%"=="%EXPECTED%" goto changed' -or
        !$cmd.Contains("[Diagnostics.Process]::GetProcessesByName('Nexus.Windows')") -or $cmd -notmatch 'Elapsed.TotalSeconds -ge 300' -or
        $cmd -notmatch 'Start-Sleep -Seconds 2' -or !$cmd.Contains($fields.CERTSHA) -or !$cmd.Contains($fields.THUMBPRINT)) {
        throw 'Invalid launcher encoding, identity, tray wait or error handling'
    }
    $publish = 0
    for ($i = 0; $i -lt $lines.Length; $i++) {
        if (!$lines[$i].StartsWith('"%PWSH%" ')) { continue }
        if ($lines[$i+1] -cnotmatch '^if not "%ERRORLEVEL%"=="0" goto (trayerror|certerror|nopwsh|failed)$') {
            throw 'Launcher must reject every nonzero PowerShell exit code'
        }
        if ($lines[$i] -cmatch ' -Command "(.*)"$') {
            $parseErrors = $null
            [void][Management.Automation.Language.Parser]::ParseInput($Matches[1], [ref]$null, [ref]$parseErrors)
            if ($parseErrors) { throw "Invalid preflight command $parseErrors" }
        } elseif ($lines[$i].EndsWith(' -PublishOnly -Commit "%EXPECTED%" -ArtifactId %ARCHIVE% -BuildRunId %RUN% -ArtifactDigest "%DIGEST%" -ToolDirectory "%~dp0tools"') -and
                  $lines[$i+1].EndsWith('goto failed')) {
            $publish++
        } else { throw 'Unexpected launcher entry point' }
    }
    if ($publish -ne 1) { throw 'Expected exactly one publish-only entry point' }
    # An in-process script block cannot reproduce pwsh -Command returning 1
    # when the last command failed silently. Run the probe in a child process.
    $probe = @($lines | Where-Object { $_.StartsWith('"%PWSH%" ') -and $_.Contains('$apps=') })
    if ($probe.Count -ne 1 -or $probe[0] -cnotmatch ' -Command "(.*)"$') { throw 'Missing tray probe' }
    $source = $Matches[1].Replace('Nexus.Windows', 'ws' + [guid]::NewGuid().ToString('N'))
    $shell = Join-Path $PSHOME $(if ($IsWindows) { 'pwsh.exe' } else { 'pwsh' })
    $result = & $shell -NoLogo -NoProfile -Command $source
    if ($LASTEXITCODE -ne 0 -or $result -cnotcontains 'WS Nexus is closed. Continuing checks.') {
        throw 'Tray probe rejected an already closed application'
    }
    $fields.Remove('COMMIT')
    Reject { Get-PublishLauncher $fields }
    $temp = [IO.Directory]::CreateTempSubdirectory('ws-tool-')
    try {
        function Invoke-WebRequest { throw 'Unexpected network request' }
        $source = $temp.CreateSubdirectory('offline tools').FullName
        $file = Join-Path $source 'sdk.nupkg'
        [IO.File]::WriteAllText($file, 'fixture')
        $hash = (Get-FileHash -LiteralPath $file).Hash
        $target = Join-Path $temp.FullName 'sdk.nupkg'
        Get-PinnedDownload 'https://example.invalid' $target $hash $source
        [IO.File]::Delete($target)
        Reject { Get-PinnedDownload 'https://example.invalid' $target ('a' * 64) $source }
        Reject { Get-PinnedDownload 'https://example.invalid' (Join-Path $temp.FullName 'missing') $hash $source }
        [IO.File]::WriteAllText((Join-Path $source 'nsis.zip'), 'modified')
        Reject { Get-ReleaseNSIS '' $temp.FullName $source }
    } finally { $temp.Delete($true) }
    Write-Host 'Offline build identity, expiry, launcher and tool integrity checks passed.'
}
