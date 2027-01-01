param(
  [switch]$NoSetup
)

$ErrorActionPreference = "Stop"

$RepoUrl = if ($env:KOFF_POINTER_REPO_URL) { $env:KOFF_POINTER_REPO_URL } else { "https://github.com/kimjaewoo2233/koff-pointer.git" }
$InstallDir = if ($env:KOFF_POINTER_HOME) { $env:KOFF_POINTER_HOME } else { Join-Path $env:USERPROFILE ".koff-pointer" }

function Require-Command($Name, $Hint) {
  if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
    throw "Error: '$Name' is required. $Hint"
  }
}

Require-Command "git" "Install Git for Windows: https://git-scm.com/download/win"
Require-Command "node" "Install Node.js 20+: https://nodejs.org"
Require-Command "dotnet" "Install .NET 8 SDK: winget install Microsoft.DotNet.SDK.8"

$NodeMajor = [int](node -p "process.versions.node.split('.')[0]")
if ($NodeMajor -lt 20) {
  throw "Error: Node.js 20+ is required (found v$(node -p 'process.versions.node'))."
}

$DotnetVersion = (dotnet --version).Trim()
$DotnetMajor = [int]($DotnetVersion.Split('.')[0])
if ($DotnetMajor -lt 8) {
  throw "Error: .NET 8+ SDK is required (found $DotnetVersion)."
}

if (-not (Get-Command "pnpm" -ErrorAction SilentlyContinue)) {
  if (Get-Command "corepack" -ErrorAction SilentlyContinue) {
    Write-Host "[koff-pointer] Enabling pnpm via corepack..."
    corepack enable pnpm | Out-Null
  }
}
Require-Command "pnpm" "Install pnpm 10+: npm install -g pnpm@10"

$Cwd = (Get-Location).Path
if ((Test-Path (Join-Path $Cwd "package.json")) -and (Test-Path (Join-Path $Cwd "native\win-core"))) {
  $TargetDir = $Cwd
  Write-Host "[koff-pointer] Installing in existing repository: $TargetDir"
  if (Test-Path (Join-Path $TargetDir ".git")) {
    $CurBranch = (git -C $TargetDir rev-parse --abbrev-ref HEAD 2>$null | Out-String).Trim()
    $Dirty = (git -C $TargetDir status --porcelain --untracked-files=no 2>$null | Out-String).Trim()
    if ($CurBranch -eq "main" -and [string]::IsNullOrEmpty($Dirty)) {
      Write-Host "[koff-pointer] Updating clean main checkout..."
      git -C $TargetDir pull --ff-only
    } else {
      Write-Host "[koff-pointer] Local edits or non-main branch detected; building current checkout without git pull."
    }
  }
} else {
  $TargetDir = $InstallDir
  if (Test-Path (Join-Path $TargetDir ".git")) {
    Write-Host "[koff-pointer] Updating existing clone at $TargetDir..."
    git -C $TargetDir pull --ff-only
  } else {
    Write-Host "[koff-pointer] Cloning $RepoUrl -> $TargetDir..."
    git clone $RepoUrl $TargetDir
  }
}

Set-Location $TargetDir
Write-Host "[koff-pointer] Installing workspace dependencies..."
pnpm install --frozen-lockfile

Write-Host "[koff-pointer] Building native Windows .NET 8 daemon (120Hz layered overlay)..."
pnpm build:native

Write-Host "[koff-pointer] Building core, CLI, MCP server, and Pointer Studio..."
pnpm build

if (-not $NoSetup) {
  Write-Host "[koff-pointer] Auto-configuring detected AI agents (MCP + SKILL.md)..."
  node packages/cli/dist/cli.js setup --apply
}

Write-Host "[koff-pointer] Stopping any stale background daemon..."
try {
  node packages/cli/dist/cli.js daemon stop | Out-Null
} catch {
  # ignore if offline
}

Write-Host "[koff-pointer] Running doctor check..."
try {
  node packages/cli/dist/cli.js doctor
} catch {
  # non-fatal during initial install
}

Write-Host ""
Write-Host "[koff-pointer] Done! Restart Claude Code / Codex / Antigravity / Cursor / Claude Desktop to load the MCP tools."
Write-Host "[koff-pointer] Future updates: koff-pointer update (or 'pnpm self-update' in $TargetDir)"
