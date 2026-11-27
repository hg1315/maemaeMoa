param(
    [int]$Port = 8765,
    [switch]$Lan
)

$ErrorActionPreference = 'Stop'
$projectDirectory = $PSScriptRoot
$pythonExecutable = Join-Path $projectDirectory '.venv\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $pythonExecutable)) {
    throw 'Run setup.ps1 first to install the project environment.'
}
$bindAddress = if ($Lan) { '0.0.0.0' } else { '127.0.0.1' }
Push-Location -LiteralPath $projectDirectory
try {
    Write-Host "Maemae Moa: http://localhost:$Port"
    # No reverse proxy in front of this launcher: do not trust X-Forwarded-For (a local client could fake its address).
    & $pythonExecutable -m uvicorn app.main:app --host $bindAddress --port $Port --no-proxy-headers
    if ($LASTEXITCODE -ne 0) { throw 'Server exited with an error.' }
}
finally { Pop-Location }
