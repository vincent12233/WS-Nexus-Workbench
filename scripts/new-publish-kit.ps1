#requires -Version 7.4
# Assemble a private signing kit from a successful GitHub Actions build. No signing or publishing here.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateRange(1,[long]::MaxValue)][long]$ArtifactId,
    [Parameter(Mandatory)][string]$ToolDirectory,
    [Parameter(Mandatory)][string]$Destination
)
. "$PSScriptRoot/stable-release.ps1"
. "$PSScriptRoot/windows-release-tools.ps1"
. "$PSScriptRoot/windows-installer.ps1"

function Get-RepositoryData([string]$Path) {
    gh api "repos/$repo/$Path" | ConvertFrom-Json -AsHashtable
}
$tools = (Get-Item -LiteralPath $ToolDirectory).FullName
$out = (Get-Item -LiteralPath $Destination).FullName
Push-Location -LiteralPath "$PSScriptRoot/.."
try {
    if ((git branch --show-current) -cne 'main' -or (git status --porcelain)) { throw '请使用干净的 main 目录。' }
    $commit = git rev-parse HEAD
    $version = Get-StableVersion
    Assert-PublishMode $version -PublishOnly
    Assert-NewVersion $version (Get-RepositoryData 'releases/latest').tag_name
    $item = Get-RepositoryData "actions/artifacts/$ArtifactId"
    $runId = [long]$item.workflow_run.id
    $run = Get-RepositoryData "actions/runs/$runId"
    $expires = [DateTimeOffset]$item.expires_at
    if ((Get-RepositoryData 'branches/main').commit.sha -cne $commit) { throw '请使用最新 main。' }
    Assert-ReleaseBuild $item $run $ArtifactId $commit 'Build-Windows-X64'

    $fields = @{
        VERSION=$version; COMMIT=$commit; ARTIFACT=$ArtifactId; RUN=$runId; DIGEST=$item.digest
        EXPIRES=$expires.UtcDateTime.ToString('yyyy-MM-dd HH:mm:ss',[cultureinfo]::InvariantCulture)
        THUMBPRINT=$pin.Thumbprint; CERTSHA=$pin.GetCertHashString([Security.Cryptography.HashAlgorithmName]::SHA256)
    }
    $cmd = Get-Content -LiteralPath "$PSScriptRoot/publish-kit.cmd.in" -Raw
    foreach ($key in $fields.Keys) { $cmd = $cmd.Replace("@$key@", [string]$fields[$key]) }
    if ($cmd -cmatch '@[A-Z]+@|[^\x00-\x7f]' -or $cmd -notmatch ' -PublishOnly ') { throw '启动模板无效。' }
    $stage = [IO.Directory]::CreateTempSubdirectory('ws-kit-')
    try {
        $cache = $stage.CreateSubdirectory('tools')
        $pins = Get-ReleaseToolHashes
        $pins['nsis.zip'] = Get-ReleaseNSISHash
        foreach ($name in $pins.Keys) {
            $copy = Join-Path $cache.FullName $name
            [IO.File]::Copy((Join-Path $tools $name), $copy)
            if ((Get-FileHash -LiteralPath $copy).Hash -ne $pins[$name]) { throw "工具摘要不匹配 $name" }
        }
        $stem = "Publish-WS-Nexus-$version"
        [IO.File]::WriteAllText((Join-Path $stage.FullName "$stem.cmd"), $cmd.ReplaceLineEndings("`r`n"), [Text.Encoding]::ASCII)
        $zip = Join-Path $out "$stem-$($commit.Substring(0,7)).zip"
        [IO.Compression.ZipFile]::CreateFromDirectory($stage.FullName, $zip)
        Get-FileHash -LiteralPath $zip
    } finally { $stage.Delete($true) }
} finally { Pop-Location }
