#requires -Version 7.4
# Export the published, verified release to a NEW private directory. Never
# accept a signed draft, publish anything, or replace an existing deployment.
param([Parameter(Mandatory)][string]$ReleaseDirectory,
      [Parameter(Mandatory)][string]$Destination)
$ErrorActionPreference='Stop'
. "$PSScriptRoot/stable-release.ps1"
$source=(Resolve-Path -LiteralPath $ReleaseDirectory).Path
if(Test-Path -LiteralPath $Destination){throw '请为本次正式版选择一个全新目录。'}
$headers=@{}
if($env:GH_TOKEN){$headers.Authorization="Bearer $env:GH_TOKEN"}
else {
    $user=$repo.Split('/')[0]
    $login=("protocol=https"+[char]10+"host=github.com"+[char]10+"username=$user"+[char]10+[char]10) | git credential fill | ConvertFrom-StringData
    if(!$login.password){throw '请使用 Git Credential Manager 登录发布仓库。'}
    $headers.Authorization="Bearer $($login.password)"
}
$latest=Invoke-RestMethod "$api/releases/latest" -Headers $headers
if($latest.draft -or $latest.prerelease -or !$latest.published_at -or $latest.tag_name -cnotmatch '\Av(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})\z' -or
   $latest.target_commitish -cnotmatch '\A[0-9a-f]{40}\z'){throw '仅接受已发布的最新 Windows 正式版。'}
$version=$latest.tag_name.Substring(1)
if([version]$version -lt [version]'0.4.1'){throw '请使用 0.4.1 或更高版本。'}
$ref=Invoke-RestMethod "$api/git/ref/tags/$($latest.tag_name)" -Headers $headers
if($ref.object.type -cne 'commit' -or $ref.object.sha -cne $latest.target_commitish){throw '发布提交与标签不符。'}
$plan=@{tag_name=$latest.tag_name;target_commitish=$latest.target_commitish;draft=$false;prerelease=$false}
$proof=Get-ReleaseProof $plan $latest
$sig=[IO.File]::ReadAllBytes("$source/publish/release-proof.sig")
if([Convert]::ToBase64String($proof) -cne [Convert]::ToBase64String([IO.File]::ReadAllBytes("$source/publish/release-proof.bin"))){
    throw '本机发布证明与 GitHub Latest 不一致。'
}
Assert-ReleaseSignature $pin $proof ([Convert]::ToBase64String($sig))
function Test-CustomerFile([string]$Path,$Asset) {
    if ((Get-Item -LiteralPath $Path).Length -ne $Asset.size -or
        "sha256:$((Get-FileHash -LiteralPath $Path).Hash)" -ne $Asset.digest){throw "安装文件与正式版不符 $($Asset.name)"}
}
foreach($asset in $latest.assets){Test-CustomerFile "$source/assets/$($asset.name)" $asset}
$out=(New-Item -ItemType Directory -Path $Destination).FullName
foreach($asset in $latest.assets){
    $file=Join-Path $out $asset.name
    [IO.File]::Copy("$source/assets/$($asset.name)",$file)
    Test-CustomerFile $file $asset
}
[IO.File]::WriteAllBytes("$out/release-proof.bin",$proof)
[IO.File]::WriteAllBytes("$out/release-proof.sig",$sig)
Write-Host "已校验并导出 $($latest.tag_name)，请将此独立目录以只读方式挂载到企业后台。"
