# Create an isolated upload root. Do not include user files, credentials or PDBs.
param([Parameter(Mandatory)][string]$Destination)
$ErrorActionPreference = 'Stop'
$target = [System.IO.Path]::GetFullPath($Destination)
if (Test-Path -LiteralPath $target) {
    if (Get-ChildItem -LiteralPath $target -Force) { throw 'The upload directory must be empty.' }
} else { New-Item -ItemType Directory -Path $target | Out-Null }
$project = Join-Path $PSScriptRoot '..' 'Nexus.WebAdmin.csproj'
$publish = Join-Path $target 'publish'
dotnet publish $project --configuration Release --runtime linux-x64 --self-contained false -p:UseAppHost=false -p:DebugType=None -p:DebugSymbols=false --output $publish
if ($LASTEXITCODE -ne 0) { throw 'dotnet publish failed.' }
foreach ($name in @('Dockerfile','start.sh')) {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination $target
}
foreach ($file in Get-ChildItem -LiteralPath $publish -Recurse -File -Force) {
    $rel = [System.IO.Path]::GetRelativePath($publish,$file.FullName).Replace('\','/')
    if ($rel -cnotmatch '^(Nexus\.WebAdmin\.(dll|deps\.json|runtimeconfig\.json|staticwebassets\.endpoints\.json)|Microsoft\.Data\.Sqlite\.dll|SQLitePCLRaw\.(core|batteries_v2|provider\.e_sqlcipher)\.dll|libe_sqlcipher\.so|wwwroot/(index\.html|console\.(js|css)|views\.js)(\.(br|gz))?)$') {
        throw "Unexpected file in upload package: $rel"
    }
}
