param(
  [switch]$NoSetup,
  [switch]$FromSource
)

$ErrorActionPreference = "Stop"

$RepoSlug = if ($env:KOFF_POINTER_REPO_SLUG) { $env:KOFF_POINTER_REPO_SLUG } else { "kimjaewoo2233/koff-pointer" }
$RepoUrl = if ($env:KOFF_POINTER_REPO_URL) { $env:KOFF_POINTER_REPO_URL } else { "https://github.com/$RepoSlug.git" }
$InstallDir = if ($env:KOFF_POINTER_HOME) { $env:KOFF_POINTER_HOME } else { Join-Path $env:USERPROFILE ".koff-pointer" }
$RequestedVersion = if ($env:KOFF_POINTER_VERSION) { $env:KOFF_POINTER_VERSION.Trim() } else { "" }

function Require-Command($Name, $Hint) {
  if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
    throw "Error: '$Name' is required. $Hint"
  }
}

Require-Command "node" "Install Node.js 20+: https://nodejs.org"
$NodeMajor = [int](node -p "process.versions.node.split('.')[0]")
if ($NodeMajor -lt 20) {
  throw "Error: Node.js 20+ is required (found v$(node -p 'process.versions.node'))."
}

function Install-FromBinaryRelease {
  $Arch = if ([Environment]::Is64BitOperatingSystem) {
    if ($env:PROCESSOR_ARCHITECTURE -eq "ARM64") { "arm64" } else { "x64" }
  } else {
    return $false
  }

  $ApiBase = if ($env:KOFF_POINTER_RELEASE_API_URL) { $env:KOFF_POINTER_RELEASE_API_URL.TrimEnd("/") } else { "https://api.github.com" }
  $ApiUrl = if ($RequestedVersion) {
    $CleanVer = $RequestedVersion.TrimStart("v")
    "$ApiBase/repos/$RepoSlug/releases/tags/v$CleanVer"
  } else {
    "$ApiBase/repos/$RepoSlug/releases/latest"
  }

  try {
    $Headers = @{ "User-Agent" = "koff-pointer-installer"; "Accept" = "application/vnd.github+json" }
    $Release = Invoke-RestMethod -Uri $ApiUrl -Headers $Headers -TimeoutSec 15
  } catch {
    return $false
  }
  if (-not $Release -or -not $Release.tag_name) { return $false }

  $Tag = [string]$Release.tag_name
  $Ver = $Tag.TrimStart("v")
  $AssetName = "koff-pointer-v$Ver-win32-$Arch.zip"
  $ArchiveAsset = $Release.assets | Where-Object { $_.name -eq $AssetName } | Select-Object -First 1
  $SumsAsset = $Release.assets | Where-Object { $_.name -eq "SHA256SUMS.txt" } | Select-Object -First 1
  if (-not $ArchiveAsset -or -not $SumsAsset) { return $false }

  $TmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("koff-pointer-dl-" + [System.Guid]::NewGuid().ToString("N"))
  $ParentDir = Split-Path -Parent $InstallDir
  $StagingDir = Join-Path $ParentDir (".koff-pointer-staging-" + $PID)
  $BackupDir = Join-Path $ParentDir (".koff-pointer-backup-" + $PID)
  New-Item -ItemType Directory -Path $TmpDir -Force | Out-Null

  try {
    $SumsPath = Join-Path $TmpDir "SHA256SUMS.txt"
    $ArchivePath = Join-Path $TmpDir $AssetName

    Write-Host "[koff-pointer] Downloading prebuilt release $Tag ($AssetName)..."
    Invoke-WebRequest -Uri $SumsAsset.browser_download_url -OutFile $SumsPath -Headers @{ "User-Agent" = "koff-pointer-installer" }
    Invoke-WebRequest -Uri $ArchiveAsset.browser_download_url -OutFile $ArchivePath -Headers @{ "User-Agent" = "koff-pointer-installer" }

    $ExpectedHash = $null
    foreach ($Line in Get-Content $SumsPath) {
      if ($Line -match "^([0-9a-fA-F]{64})\s+\*?$([regex]::Escape($AssetName))$") {
        $ExpectedHash = $Matches[1].ToLowerInvariant()
        break
      }
    }
    if (-not $ExpectedHash) {
      throw "Error: SHA-256 entry for $AssetName missing in SHA256SUMS.txt."
    }
    $ActualHash = (Get-FileHash -Path $ArchivePath -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($ActualHash -ne $ExpectedHash) {
      throw "Error: SHA-256 checksum mismatch for $AssetName (expected $ExpectedHash, got $ActualHash)."
    }
    Write-Host "[koff-pointer] SHA-256 verified."

    if (Test-Path $StagingDir) { Remove-Item -Recurse -Force $StagingDir }
    New-Item -ItemType Directory -Path $StagingDir -Force | Out-Null
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [System.IO.Compression.ZipFile]::ExtractToDirectory($ArchivePath, $StagingDir)

    $ExistingCli = Join-Path $InstallDir "packages\cli\dist\cli.js"
    if (Test-Path $ExistingCli) {
      try { node $ExistingCli daemon stop | Out-Null } catch { }
    }

    if (Test-Path $InstallDir) {
      if (Test-Path $BackupDir) { Remove-Item -Recurse -Force $BackupDir }
      Rename-Item -Path $InstallDir -NewName (Split-Path -Leaf $BackupDir)
    }
    try {
      Rename-Item -Path $StagingDir -NewName (Split-Path -Leaf $InstallDir)
      if (Test-Path $BackupDir) { Remove-Item -Recurse -Force $BackupDir }
    } catch {
      if ((Test-Path $BackupDir) -and (-not (Test-Path $InstallDir))) {
        Rename-Item -Path $BackupDir -NewName (Split-Path -Leaf $InstallDir)
      }
      throw
    }

    return $true
  } finally {
    if (Test-Path $TmpDir) { Remove-Item -Recurse -Force $TmpDir }
    if (Test-Path $StagingDir) { Remove-Item -Recurse -Force $StagingDir }
  }
}

$Cwd = (Get-Location).Path
$InLocalRepo = (Test-Path (Join-Path $Cwd "package.json")) -and (Test-Path (Join-Path $Cwd "native\win-core"))
$InstalledBinary = $false

if (-not $InLocalRepo -and -not $FromSource) {
  if (Install-FromBinaryRelease) {
    $InstalledBinary = $true
    $TargetDir = $InstallDir
  } else {
    Write-Host "[koff-pointer] No prebuilt release archive found for this version/arch; falling back to source build."
  }
}

if (-not $InstalledBinary) {
  Require-Command "git" "Install Git for Windows: https://git-scm.com/download/win"
  Require-Command "dotnet" "Install .NET 8 SDK: winget install Microsoft.DotNet.SDK.8"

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

  if ($InLocalRepo) {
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
}

Set-Location $TargetDir
if (-not $NoSetup) {
  Write-Host "[koff-pointer] Auto-configuring detected AI agents (MCP + SKILL.md + CLI shim)..."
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
Write-Host "[koff-pointer] Future updates: koff-pointer update (or 'koff-pointer upgrade' / 'pnpm self-update')"
