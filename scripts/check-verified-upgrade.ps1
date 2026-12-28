#requires -Version 7.4
# Offline fixtures only. No credentials, network, installed application or real database.
& {
    $ErrorActionPreference = 'Stop'
    . "$PSScriptRoot/install-verified.ps1"
    . "$PSScriptRoot/windows-release-tools.ps1"

    function Reject([scriptblock]$Action, [string]$Reason) {
        try { & $Action } catch {
            if ($_.Exception.Message -notmatch $Reason) { throw }
            return
        }
        throw "Unexpectedly accepted $Action"
    }
    function Save-ReleaseDownload { throw 'Unexpected network request' }
    function Get-UpgradeVersion([string]$Path) {
        if ($Path -eq $fake.WrongBinary) { return '0.2.31+' + ('f' * 40) }
        return $fake.Version
    }
    function Get-UpgradePaths { return $paths }
    function Get-Process { return $null }
    function Get-UpgradeInstallation { return $fake.Active }
    function Start-Process {
        if (!(Get-ChildItem -LiteralPath $paths.Copies -Recurse -Filter workspace.db)) { throw 'Missing backup' }
        $fake.Switches++
        $fake.Active = $after
        return @{ ExitCode=0 }
    }

    $tmp = [IO.Directory]::CreateTempSubdirectory('ws-upgrade-check-')
    try {
        $base = $tmp.FullName
        $paths = @{ Database="$base/workspace.db"; Copies="$base/backups" }
        $source = [IO.Directory]::CreateDirectory("$base/source").FullName
        $output = [IO.Directory]::CreateDirectory("$base/download").FullName
        [void][IO.Directory]::CreateDirectory("$source/Device")
        $files = 'Nexus.Windows.exe','Nexus.Windows.dll','Nexus.Core.dll','Nexus.Uninstall.exe',
            'WebView2Loader.dll','e_sqlcipher.dll','Device/login.mjs','Device/node.exe','Device/LICENSES.txt','Device/NODE-LICENSE.txt'
        $manifest = "$source/Nexus.files.sha256"
        $lines = foreach ($file in $files) {
            [IO.File]::WriteAllText("$source/$file", "synthetic $file")
            (Get-FileHash -LiteralPath "$source/$file").Hash + '  ' + $file
        }
        [IO.File]::WriteAllLines($manifest, [string[]]$lines)
        $digest = (Get-FileHash -LiteralPath $manifest).Hash
        $commit = 'a' * 40
        $record = @{ Version=''; Schema=13; Digest=$digest; Previous=$null }
        $fake = @{ Switches=0 }
        foreach ($patch in 30,31,32) {
            $record.Version = "0.2.$patch.0"
            $fake.Version = "0.2.$patch+$commit"
            Assert-UpgradeRecord $record $fake.Version $source
            foreach ($schema in 12,14,$true) {
                $bad = $record.Clone()
                $bad.Schema = $schema
                Reject { Assert-UpgradeRecord $bad $fake.Version $source } '安装记录'
            }
        }
        Reject { Assert-UpgradeRecord $record "0.2.31+$commit" $source } '安装记录'
        Reject { Assert-UpgradeRecord $record '0.2.32+short' $source } '安装记录'
        $fake.WrongBinary = Join-Path $source 'Nexus.Core.dll'
        Reject { Assert-UpgradeRecord $record $fake.Version $source } '版本不一致'
        $fake.WrongBinary = $null
        foreach ($extra in 'Nexus.Windows.EXE','../outside.dll','Device//node.exe','c:/external.exe') {
            [IO.File]::WriteAllLines($manifest, [string[]]($lines + "$digest  $extra"))
            $record.Digest = (Get-FileHash -LiteralPath $manifest).Hash
            Reject { Assert-UpgradeRecord $record $fake.Version $source } '不安全的路径'
        }
        [IO.File]::WriteAllLines($manifest, [string[]]$lines)
        $record.Digest = $digest
        [IO.File]::WriteAllText("$source/Device/login.mjs", 'tampered')
        Reject { Assert-UpgradeRecord $record $fake.Version $source } 'SHA-256'
        [IO.File]::WriteAllText("$source/Device/login.mjs", 'synthetic Device/login.mjs')

        $stem = 'WS-Nexus-0.2.32-Windows-x64'
        $setup = "$base/$stem-Setup.exe"
        $zip = "$base/$stem.zip"
        [IO.File]::WriteAllText($setup,'synthetic setup')
        [IO.Compression.ZipFile]::CreateFromDirectory($source,$zip)
        $setupHash = (Get-FileHash -LiteralPath $setup).Hash.ToLowerInvariant()
        $zipHash = (Get-FileHash -LiteralPath $zip).Hash.ToLowerInvariant()
        [IO.File]::WriteAllLines("$base/SHA256SUMS.txt", @("$setupHash  $stem-Setup.exe","$zipHash  $stem.zip"))
        $assets = foreach ($name in "$stem-Setup.exe","$stem.zip",'SHA256SUMS.txt') {
            @{ name=$name; state='uploaded'; digest='sha256:' + (Get-FileHash -LiteralPath "$base/$name").Hash.ToLowerInvariant()
               browser_download_url="https://github.com/vincent12233/WS-Nexus-Desktop/releases/download/v0.2.32/$name" }
        }
        $release = @{ tag_name='v0.2.32'; draft=$false; prerelease=$false; assets=$assets }
        $hash = Get-VerifiedReleaseFiles $release '' $output -Cache @($base) 6>$null
        if ($hash -cne $setupHash) { throw 'Unexpected setup hash' }
        Assert-PublishMode '0.2.32'
        Assert-PublishMode '0.2.32' -PublishOnly
        foreach ($unsupported in '0.4.2','0.4.01','v0.4.1','0.4.1-rc','0.4.1+build','0.04.0','0.4.00','v0.4.0','0.4.0-preview','0.4.0+build','0.2.34','0.2.41','0.3.0','0.3.5','0.3.40','0.3.04','v0.3.4','0.3.4-rc','0.3.4+build',"0.3.4`n",
                                '0.3.30','0.3.03','v0.3.3','0.3.3-rc','0.3.3+build',"0.3.3`n",
                                '0.3.20','0.3.02','v0.3.2','0.3.2-rc','0.3.2+build',"0.3.2`n",'0.3.01','0.3.10','v0.3.1','0.3.1-rc','0.3.1+build',"0.3.1`n",'0.2.040','0.2.400','v0.2.40','0.2.40-rc','0.2.40+build',"0.2.40`n",
                                '0.2.039','0.2.390','v0.2.39','0.2.39-rc','0.2.39+build',"0.2.39`n",
                                '0.2.038','0.2.380','v0.2.38','0.2.38-rc','0.2.38+build',"0.2.38`n",
                                '0.2.037','0.2.370','v0.2.37','0.2.37-rc','0.2.37+build',"0.2.37`n",
                                '0.2.036','0.2.360','v0.2.36','0.2.36-rc','0.2.36+build',"0.2.36`n") {
            Reject { Assert-PublishMode $unsupported -PublishOnly } '不支持此发布入口'
            try { Get-VerifiedReleaseFiles $release '' $output -Version $unsupported }
            catch [System.Management.Automation.ParameterBindingException] { continue }
            throw "Unexpectedly accepted download version $unsupported"
        }
        foreach ($targetVersion in '0.2.33','0.2.35','0.2.36','0.2.37','0.2.38','0.2.39','0.2.40','0.3.1','0.3.2','0.3.3','0.3.4','0.4.0','0.4.1') {
            Assert-PublishMode $targetVersion -PublishOnly
            Reject { Assert-PublishMode $targetVersion } '请指定 -PublishOnly'
            Reject { Get-VerifiedReleaseFiles $release '' $output -Version $targetVersion } '正式版类型'
            $releaseForVersion = @{ tag_name="v$targetVersion"; draft=$false; prerelease=$false; assets=$assets }
            Reject { Get-VerifiedReleaseFiles $releaseForVersion '' $output -Version $targetVersion } '公开附件元数据'
            $assetsForVersion = foreach ($asset in $assets) {
                $entry = $asset.Clone()
                $entry.name = $asset.name.Replace('0.2.32',$targetVersion)
                $entry.browser_download_url = $asset.browser_download_url.Replace('0.2.32',$targetVersion)
                if ($entry.name -cne $asset.name) { [IO.File]::Copy("$base/$($asset.name)", "$base/$($entry.name)") }
                $entry
            }
            $releaseForVersion.assets = $assetsForVersion
            $outputForVersion = [IO.Directory]::CreateDirectory("$base/download-$targetVersion").FullName
            $verifiedForVersion = Get-VerifiedReleaseFiles $releaseForVersion $base $outputForVersion -Version $targetVersion -Cache @($base) 6>$null
            if ($verifiedForVersion -cne $setupHash) { throw "Unexpected $targetVersion setup hash" }
        }
        $release.tag_name = 'v0.2.30'
        Reject { Get-VerifiedReleaseFiles $release '' $output -Cache @($base) } '正式版类型'
        $oldStamp = "$source/installed.json"
        [IO.File]::WriteAllText($oldStamp, 'synthetic old stamp')
        $fake.Active = @{ Id='b' * 32; Version="0.2.31+$commit"; Digest=$digest; Target="$source/Nexus.Windows.exe"
            Stamp=$oldStamp; StampHash=(Get-FileHash -LiteralPath $oldStamp).Hash }
        $after = @{ Id='c' * 32; Previous=$fake.Active.Id; Version=$fake.Version; Digest=$digest; Target="$source/Nexus.Windows.exe" }
        [IO.File]::WriteAllBytes($paths.Database, [Security.Cryptography.RandomNumberGenerator]::GetBytes(1024))
        $original = (Get-FileHash -LiteralPath $paths.Database).Hash
        $request = @{ Setup="$output/$stem-Setup.exe"; ExpectedHash=$hash; Commit=$commit }
        if ((Test-VerifiedUpgrade) -ne 'Ready') { throw 'Prior version not recognized' }
        $badSetup = $request.Clone()
        $badSetup.ExpectedHash = '0' * 64
        Reject { Install-VerifiedRelease @badSetup } 'SHA-256'
        $downloaded = Join-Path $output "$stem.zip"
        [IO.File]::AppendAllText($downloaded, 'tampered')
        Reject { Install-VerifiedRelease @request } 'SHA-256'
        [IO.File]::Copy($zip, $downloaded, $true)
        [IO.File]::WriteAllText(($paths.Database+'-wal'), 'busy')
        Reject { Install-VerifiedRelease @request } '数据库日志'
        [IO.File]::Delete(($paths.Database+'-wal'))
        Install-VerifiedRelease @request 6>$null
        Install-VerifiedRelease @request 6>$null
        if ((Test-VerifiedUpgrade) -ne 'Installed' -or $fake.Switches -ne 1) { throw 'Expected exactly one upgrade' }
        $backups = @(Get-ChildItem -LiteralPath $paths.Copies -Recurse -Filter workspace.db)
        if ($backups.Count -ne 1) { throw 'Expected one backup' }
        Assert-UpgradeHash $backups[0].FullName $original
        Assert-UpgradeHash $paths.Database $original
        Write-Host 'Offline publish-only, release asset, v13 installation, manifest, backup, upgrade and idempotency checks passed.'
    } finally { $tmp.Delete($true) }
}
