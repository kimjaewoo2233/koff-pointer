$ErrorActionPreference = "Stop"
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$outDir = Join-Path $dir "bin"
New-Item -ItemType Directory -Force -Path $outDir | Out-Null

dotnet publish (Join-Path $dir "KoffPointerWinDaemon\KoffPointerWinDaemon.csproj") `
  -c Release `
  -o $outDir `
  --nologo

$exePath = Join-Path $outDir "koff-pointer-daemon.exe"
if (-not (Test-Path $exePath)) {
  throw "Expected daemon binary not found at $exePath"
}
Write-Host "Built $exePath"
