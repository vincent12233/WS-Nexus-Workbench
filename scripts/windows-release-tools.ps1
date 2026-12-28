#requires -Version 7.4
. "$PSScriptRoot/release-download.ps1"

function Get-ReleaseToolHashes {
    return @{
        'sdk.nupkg'='4c2e0d85f3490e7f7c065c35b4c47fe913b1bc9627e9711ae349b2cdc7edc791'
        '7zr.exe'='e80db2dad715a6c5adabe292d31ed54e11f4e9b99ca349827b50573b175891bc'
        '7z2606-x64.exe'='9b697f65ecc2d9b0152f5ee96d72dde522a7827690349d9307935dacf40f42ec'
        'python.nupkg'='dce409744b088f94c6e37ba41f8100c384c27e029e843237364c602d30d475e5'
    }
}

# Resolve tools for one signing run. Downloads have fixed versions and SHA-256;
# they live under the user's temporary folder. No change to PATH or Windows.
function Get-PinnedDownload([string]$Uri,[string]$File,[string]$Hash,[string]$ToolDirectory) {
    if (!$Uri.StartsWith('https://') -or $Hash -notmatch '^[0-9a-f]{64}$') { throw '无效的工具来源。' }
    $name = [IO.Path]::GetFileName($File)
    if ($ToolDirectory) {
        # Fail closed on missing or modified files. Only extract the checked copy.
        [IO.File]::Copy((Join-Path $ToolDirectory $name), $File)
    } else {
        Write-Host "正在下载并校验 $name"
        Invoke-WebRequest -Uri $Uri -OutFile $File -MaximumRetryCount 2 -RetryIntervalSec 3 -ConnectionTimeoutSeconds 120 -OperationTimeoutSeconds 300
    }
    if ((Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash -ne $Hash) {
        throw "工具包 SHA-256 不匹配，未运行 $File"
    }
}
function Test-MicrosoftSignTool([string]$File) {
    if (!$File -or !(Test-Path -LiteralPath $File -PathType Leaf)) { return $false }
    try {
        $s = Get-AuthenticodeSignature -LiteralPath $File -ErrorAction Stop
        return $s.Status -eq 'Valid' -and $s.SignerCertificate.Subject -match '(^|, )O=Microsoft Corporation(,|$)'
    } catch { return $false }
}
function Find-SigningTool {
    $roots = @(
        foreach ($key in 'HKLM:\SOFTWARE\Microsoft\Windows Kits\Installed Roots','HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows Kits\Installed Roots') {
            (Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue).KitsRoot10
        }
        foreach ($pf in ${env:ProgramFiles(x86)},$env:ProgramW6432,$env:ProgramFiles) {
            if ($pf) { Join-Path $pf 'Windows Kits/10' }
        }
        if ($env:WindowsSdkDir) { $env:WindowsSdkDir }
    )
    $candidates = @(
        foreach ($root in ($roots | Where-Object { $_ } | Select-Object -Unique)) {
            $bin = Join-Path $root 'bin'
            Get-ChildItem -LiteralPath $bin -Directory -ErrorAction SilentlyContinue |
                Where-Object Name -Match '^10\.0\.\d+\.\d+$' |
                Sort-Object { [version]$_.Name } -Descending |
                ForEach-Object { Join-Path $_.FullName 'x64/signtool.exe' }
            Join-Path $bin 'x64/signtool.exe'
            Join-Path $root 'App Certification Kit/signtool.exe'
        }
        (Get-Command signtool.exe -CommandType Application -All -ErrorAction SilentlyContinue).Source
    )
    foreach ($file in $candidates) {
        if ($file -and (Test-MicrosoftSignTool $file)) { return (Get-Item -LiteralPath $file).FullName }
    }
}
function Get-PublishTools([string]$TempDirectory,[string]$ToolDirectory) {
    $ErrorActionPreference = 'Stop'
    $PSNativeCommandUseErrorActionPreference = $true
    $ProgressPreference = 'SilentlyContinue'
    $temp = $TempDirectory
    $sig = $zip = $py = $null
    $hashes = Get-ReleaseToolHashes
    if (!$ToolDirectory) {
        $sig = Find-SigningTool
        $zip = @("$env:ProgramFiles/7-Zip/7z.exe","${env:ProgramFiles(x86)}/7-Zip/7z.exe",
            (Get-Command 7z.exe -CommandType Application -ErrorAction SilentlyContinue).Source) |
            Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Leaf) } | Select-Object -First 1
        $py = (Get-Command python.exe -CommandType Application -All -ErrorAction SilentlyContinue |
            Where-Object { $_.Source -notlike '*\Microsoft\WindowsApps\*' } | Select-Object -First 1).Source
        if ($py) {
            try { & $py -I -B -c 'import sys,zipfile,struct,hashlib,xml.etree.ElementTree; sys.exit(sys.version_info < (3,11))' }
            catch { $py = $null }
        }
    }
    if (!$sig) {
        Write-Host '正在校验微软 Windows SDK Build Tools。'
        Write-Host 'Microsoft Windows SDK 许可 https://aka.ms/WinSDKLicenseURL'
        Get-PinnedDownload 'https://api.nuget.org/v3-flatcontainer/microsoft.windows.sdk.buildtools/10.0.26100.9457/microsoft.windows.sdk.buildtools.10.0.26100.9457.nupkg' "$temp/sdk.nupkg" $hashes['sdk.nupkg'] $ToolDirectory
        [IO.Compression.ZipFile]::ExtractToDirectory("$temp/sdk.nupkg","$temp/sdk")
        $sig = "$temp/sdk/bin/10.0.26100.0/x64/signtool.exe"
        if (!(Test-MicrosoftSignTool $sig)) { throw '无法验证微软 SignTool 的签名，已停止。' }
    }
    if (!$zip) {
        $base = 'https://github.com/ip7z/7zip/releases/download/26.06'
        Get-PinnedDownload "$base/7zr.exe" "$temp/7zr.exe" $hashes['7zr.exe'] $ToolDirectory
        Get-PinnedDownload "$base/7z2606-x64.exe" "$temp/7z2606-x64.exe" $hashes['7z2606-x64.exe'] $ToolDirectory
        & "$temp/7zr.exe" e -t7z "$temp/7z2606-x64.exe" "-o$temp/7zip" 7z.exe 7z.dll -y | Out-Null
        $zip = "$temp/7zip/7z.exe"
        if ((Get-FileHash -LiteralPath $zip).Hash -ne 'DC0493429FE28136FCB177A0E77C9875CBB3B0BFF5F2F8EEBA4DF302E98CEF76' -or
            (Get-FileHash -LiteralPath "$temp/7zip/7z.dll").Hash -ne '500DB9EB17F3C21B729BA41DD02ECFE1823DA05028C7E4BA129084CC74CC364E') {
            throw '解压的 7-Zip 文件与官方版本不符。'
        }
    }
    if (!$py) {
        Get-PinnedDownload 'https://api.nuget.org/v3-flatcontainer/python/3.13.17/python.3.13.17.nupkg' "$temp/python.nupkg" $hashes['python.nupkg'] $ToolDirectory
        [IO.Compression.ZipFile]::ExtractToDirectory("$temp/python.nupkg","$temp/python")
        $py = "$temp/python/tools/python.exe"
    }
    $tools = @{SignTool=(Get-Item -LiteralPath $sig).FullName; SevenZip=(Get-Item -LiteralPath $zip).FullName; Python=(Get-Item -LiteralPath $py).FullName}
    if (!((& $tools.SevenZip i) -match '\bNsis\b')) { throw '7-Zip 不支持 NSIS 解包。' }
    & $tools.Python -I -B -c 'import sys,zipfile,struct,hashlib,xml.etree.ElementTree; sys.exit(sys.version_info < (3,11))'
    Write-Host "签名和验收工具已就绪。SignTool $($tools.SignTool)"
    return $tools
}

# Keep the generated CMD independent of the Windows console code page.
function Get-PublishLauncher([hashtable]$fields) {
    $cmd = Get-Content -LiteralPath "$PSScriptRoot/publish-kit.cmd.in" -Raw
    foreach ($key in $fields.Keys) { $cmd = $cmd.Replace("@$key@", [string]$fields[$key]) }
    if ($cmd -cmatch '@[A-Z]+@|[^\x00-\x7f]' -or $cmd -notmatch ' -PublishOnly ') { throw '启动模板无效。' }
    return $cmd.ReplaceLineEndings("`r`n")
}

# Only the original 0.2.32 workflow may also upgrade the signing workstation.
function Assert-PublishMode([string]$Version, [switch]$PublishOnly) {
    if (!@('0.2.32','0.2.33','0.2.35','0.2.36','0.2.37','0.2.38','0.2.39','0.2.40','0.3.1','0.3.2','0.3.3','0.3.4','0.4.0','0.4.1').Contains($Version)) { throw '当前版本不支持此发布入口。' }
    if ($Version -cne '0.2.32' -and !$PublishOnly) { throw '请指定 -PublishOnly，仅发布并校验，不覆盖安装。' }
}

# Only download the three canonical public URLs. The release token never goes to the CDN.
function Get-VerifiedReleaseFiles($Release, [string]$LocalAssets, [string]$Destination, [string[]]$Cache = @(),
    [ValidateSet('0.2.32','0.2.33','0.2.35','0.2.36','0.2.37','0.2.38','0.2.39','0.2.40','0.3.1','0.3.2','0.3.3','0.3.4','0.4.0','0.4.1')][string]$Version = '0.2.32') {
    $stem = "WS-Nexus-$Version-Windows-x64"
    $tag = "v$Version"
    if ($Release.tag_name -cne $tag -or $Release.draft -or $Release.prerelease -or $Release.assets.Count -ne 3) {
        throw '正式版类型、版本或附件数量不符。'
    }
    foreach ($name in "$stem-Setup.exe","$stem.zip",'SHA256SUMS.txt') {
        $items = @($Release.assets | Where-Object { $_.name -ceq $name })
        $url = "https://github.com/vincent12233/WS-Nexus-Desktop/releases/download/$tag/$name"
        if ($items.Count -ne 1 -or $items[0].state -cne 'uploaded' -or $items[0].browser_download_url -cne $url -or
            $items[0].digest -cnotmatch '\Asha256:[a-f0-9]{64}\z') { throw "公开附件元数据错误 $name" }
        $hash = $items[0].digest.Substring(7)
        if ($LocalAssets -and (Get-FileHash -LiteralPath (Join-Path $LocalAssets $name)).Hash -ne $hash) {
            throw "公开附件与本机签名文件不符 $name"
        }
        $file = Join-Path $Destination $name
        $copied = $false
        foreach ($dir in $Cache) {
            $candidate = Join-Path $dir $name
            if (![IO.File]::Exists($candidate)) { continue }
            Assert-UpgradePath $candidate
            if ((Get-FileHash -LiteralPath $candidate).Hash -ne $hash) { continue }
            [IO.File]::Copy($candidate, $file, $false)
            Assert-UpgradeHash $file $hash
            Write-Host "已按公开摘要核对本机附件 $name"
            $copied = $true
            break
        }
        if (!$copied) {
            Save-ReleaseDownload -Uri $url -File $file -Size $items[0].size -Digest $items[0].digest
        }
        if ($name -ceq "$stem-Setup.exe") { $setupHash = $hash }
    }
    return $setupHash
}
