# 用途：给采集和生成脚本找一个运行环境。有能用的 Python 或 Node 就直接用，没有才下载。
# 用法：powershell -NoProfile -ExecutionPolicy Bypass -File setup.ps1
# 为什么：很多电脑两样都没有。下载的是 Node 官方便携版，只放在技能目录的 .runtime 里，
#         不要管理员权限，不改 PATH、注册表和系统设置，删掉文件夹就干净。
$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

$Version = 'v24.24.0'
$Sha = @{ 'win-x64' = '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc'; 'win-arm64' = 'e182bd1026a6811c5ef22d8380dcc0bbb78006f752ee911f830f9b418e0da22f' }
# 镜像排前面：国内连官网常只有几十 KB/s。校验值写死，来源不影响安全
$Sources = @('https://cdn.npmmirror.com/binaries/node/', 'https://nodejs.org/dist/')
$Scripts = $PSScriptRoot
$Runtime = Join-Path (Split-Path $Scripts -Parent) '.runtime'

function Get-VersionText($exe, $extra) {
    try {
        $all = @($extra) + @('--version') | Where-Object { $_ }
        $out = & $exe $all 2>$null
        if ($LASTEXITCODE -eq 0) { return [string]($out | Select-Object -First 1) }
    } catch {}
    return ''
}

function Show-Commands($what, $run, $ext) {
    Write-Output "运行环境：$what"
    Write-Output "采集命令：$run `"$(Join-Path $Scripts "collect.$ext")`""
    Write-Output "生成命令：$run `"$(Join-Path $Scripts "finish.$ext")`" `"<材料目录>`""
}

foreach ($c in @(@('python', ''), @('python3', ''), @('py', '-3'))) {
    if (-not (Get-Command $c[0] -ErrorAction SilentlyContinue)) { continue }
    $v = Get-VersionText $c[0] $c[1]
    if ($v -match '^Python 3\.(\d+)' -and [int]$Matches[1] -ge 8) {
        $run = (($c[0] + ' ' + $c[1]).Trim())
        Show-Commands $v $run 'py'
        exit 0
    }
}
if (Get-Command node -ErrorAction SilentlyContinue) {
    $v = Get-VersionText 'node' ''
    if ($v -match '^v(\d+)' -and [int]$Matches[1] -ge 18) { Show-Commands "Node $v" 'node' 'mjs'; exit 0 }
}
$Node = Join-Path $Runtime 'node.exe'
if ((Test-Path $Node) -and (Get-VersionText $Node '') -eq $Version) {
    Show-Commands "Node $Version（本文件夹里的便携版）" "& `"$Node`"" 'mjs'
    exit 0
}

$arch = $env:PROCESSOR_ARCHITEW6432
if (-not $arch) { $arch = $env:PROCESSOR_ARCHITECTURE }
if ($arch -eq 'AMD64') { $key = 'win-x64' }
elseif ($arch -eq 'ARM64') { $key = 'win-arm64' }
else { Write-Output "没法准备运行环境：这台电脑的处理器是 $arch，没有对应的 Node 便携版。"; exit 1 }

Write-Output '缺一个运行环境，我下载一份放在这个文件夹里。'
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}
New-Item -ItemType Directory -Force -Path $Runtime | Out-Null
$zip = Join-Path $Runtime 'node.zip'
$got = $false
foreach ($base in $Sources) {
    $url = "$base$Version/node-$Version-$key.zip"
    foreach ($try in 1, 2) {
        Write-Output "下载（第 $try 次）：$url"
        try {
            Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing -TimeoutSec 60 -ErrorAction Stop
            $got = $true
        } catch { Write-Output "  没下成：$($_.Exception.Message)" }
        if ($got) { break }
    }
    if ($got) { break }
}
if (-not $got) { Write-Output '两个下载源都连不上，没法准备运行环境。'; exit 1 }

$actual = (Get-FileHash -Algorithm SHA256 -Path $zip).Hash.ToLower()
if ($actual -ne $Sha[$key]) {
    Remove-Item -Force $zip
    Write-Output '下载的文件校验不对，已经删掉。不要使用，请换个网络再试。'
    exit 1
}
try {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive = [System.IO.Compression.ZipFile]::OpenRead($zip)
    try {
        $entry = $archive.Entries | Where-Object { $_.FullName -eq "node-$Version-$key/node.exe" }
        [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $Node, $true)
    } finally { $archive.Dispose() }
} catch { Write-Output "解压失败：$($_.Exception.Message)"; exit 1 }
Remove-Item -Force $zip
if ((Get-VersionText $Node '') -ne $Version) { Write-Output '下载的 Node 运行不起来，可能被安全软件拦了。'; exit 1 }
Show-Commands "Node $Version（本文件夹里的便携版）" "& `"$Node`"" 'mjs'
exit 0
