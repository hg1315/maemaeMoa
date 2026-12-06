<#
.SYNOPSIS
    매매모아 소스 사본(git archive)을 NAS에 올려 /volume1/docker/maemae-moa/src 에 푼다.

.DESCRIPTION
    PC에서 실행한다. 저장소 폴더를 통째로 올리지 않고 커밋 하나의 추적 파일만 tar로 묶는다
    (data/, .venv/, .tools/, .git 은 들어가지 않는다). 관리자 계정의 SSH 키로 홈 폴더에 올린 뒤,
    NAS에서 sudo로 src 를 바꿔 넣는다(이전 사본은 src.prev 로 하나 남긴다). src/.moa-commit 에 커밋 해시를 적어
    nas-install.sh 가 이미지 태그로 쓴다.

    sudo 비밀번호를 물으므로 ssh -t 로 연결한다. PC의 데이터와 서버(8765·8780)는 건드리지 않는다.

.EXAMPLE
    .\deploy\push-to-nas.ps1 -User admin2 -Commit HEAD
    .\deploy\push-to-nas.ps1 -Host 192.168.50.94 -User admin2 -Commit 3184c93 -Install
#>
[CmdletBinding()]
param(
    # PowerShell 자동 변수 $Host 와 겹치지 않게 변수 이름은 NasHost, 매개변수는 -Host 로도 받는다.
    [Alias('Host')]
    [string]$NasHost = '192.168.50.94',
    [Parameter(Mandatory = $true)]
    [string]$User,
    [string]$Commit = 'HEAD',
    [int]$Port = 22,
    [string]$KeyPath = (Join-Path $HOME '.ssh\nas_ed25519'),
    [string]$RemoteDir = '/volume1/docker/maemae-moa',
    # 올린 뒤 NAS에서 바로 sudo sh src/deploy/nas-install.sh 를 실행한다.
    [switch]$Install
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function Invoke-Native([string]$File, [string[]]$Arguments) {
    & $File @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$File 실패(종료 코드 $LASTEXITCODE)" }
}

if ($User -notmatch '^[A-Za-z0-9._-]+$') { throw "NAS 계정 이름에 쓸 수 없는 글자가 있습니다: $User" }
if ($NasHost -notmatch '^[A-Za-z0-9.:-]+$') { throw "NAS 주소 형식이 이상합니다: $NasHost" }
if ($RemoteDir -notmatch '^/[A-Za-z0-9._/-]+$' -or $RemoteDir -match '\.\.') { throw "RemoteDir 는 절대 경로여야 합니다: $RemoteDir" }
if (-not (Test-Path -LiteralPath $KeyPath -PathType Leaf)) { throw "SSH 키가 없습니다: $KeyPath" }
foreach ($tool in 'git', 'ssh', 'scp') {
    if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { throw "$tool 명령이 없습니다(Windows OpenSSH 클라이언트·Git 설치)." }
}

$repo = (& git -C $PSScriptRoot rev-parse --show-toplevel).Trim()
if ($LASTEXITCODE -ne 0) { throw '저장소를 찾지 못했습니다.' }
$sha = (& git -C $repo rev-parse --verify "$Commit^{commit}").Trim()
if ($LASTEXITCODE -ne 0 -or $sha -notmatch '^[0-9a-f]{40,64}$') { throw "커밋을 찾지 못했습니다: $Commit" }
$short = $sha.Substring(0, 7)
$version = (& git -C $repo show "${sha}:VERSION").Trim()
Write-Host "[매매모아] 올릴 커밋 $short (앱 버전 $version) -> ${User}@${NasHost}:$RemoteDir/src"

# 산출물은 Git 밖(dist/)에 잠깐 두고 끝나면 지운다.
$outDir = Join-Path $repo 'dist\nas'
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$tar = Join-Path $outDir "maemae-moa-$short.tar"
$unpack = Join-Path $outDir "maemae-moa-unpack-$short.sh"

$remoteTar = "maemae-moa-$short.tar"
$remoteScript = "maemae-moa-unpack-$short.sh"
# NAS에서 sudo 로 실행할 풀기 스크립트. 홈 폴더(~)의 tar 를 src.new 에 풀고 src 와 바꾼다.
$script = @"
#!/bin/sh
set -eu
home=`$(cd "`$(dirname "`$0")" && pwd)
base='$RemoteDir'
mkdir -p "`$base"
rm -rf "`$base/src.new"
mkdir "`$base/src.new"
tar -xf "`$home/$remoteTar" -C "`$base/src.new"
printf '%s\n' '$sha' > "`$base/src.new/.moa-commit"
if [ -d "`$base/src" ]; then rm -rf "`$base/src.prev"; mv "`$base/src" "`$base/src.prev"; fi
mv "`$base/src.new" "`$base/src"
chown -R root:root "`$base/src"
rm -f "`$home/$remoteTar" "`$home/$remoteScript"
echo "[매매모아] 풀기 완료: `$base/src (커밋 $short)"
"@

try {
    # core.autocrlf=false: 이 PC의 autocrlf=true 때문에 VERSION 등이 CRLF로 담기는 것을 막는다(문서 8절).
    Invoke-Native git @('-C', $repo, '-c', 'core.autocrlf=false', 'archive', '--format=tar', '-o', $tar, $sha)
    [IO.File]::WriteAllText($unpack, ($script -replace "`r`n", "`n"), (New-Object Text.UTF8Encoding $false))
    $size = [math]::Round((Get-Item -LiteralPath $tar).Length / 1MB, 1)
    Write-Host "[매매모아] tar $size MB 를 올립니다."

    $sshOptions = @('-i', $KeyPath, '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=no')
    Invoke-Native scp ($sshOptions + @('-P', "$Port", $tar, $unpack, "${User}@${NasHost}:"))

    $remote = "sudo sh ~/$remoteScript"
    if ($Install) { $remote += " && sudo sh $RemoteDir/src/deploy/nas-install.sh $sha" }
    Invoke-Native ssh ($sshOptions + @('-t', '-p', "$Port", "${User}@${NasHost}", $remote))
    if (-not $Install) {
        Write-Host "[매매모아] 다음: ssh 로 접속해 'sudo sh $RemoteDir/src/deploy/nas-install.sh' 를 실행하세요."
    }
}
finally {
    Remove-Item -LiteralPath $tar, $unpack -Force -ErrorAction SilentlyContinue
}
