#requires -Version 7.4
# Offline fixtures. Never run the launcher, call GitHub or sign a file.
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
    Write-Host 'Offline build identity, expiry and tool integrity checks passed.'
}
