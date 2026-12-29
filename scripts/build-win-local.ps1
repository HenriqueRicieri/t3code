param(
  [switch]$SkipBuild,
  [switch]$SkipResourceMonitor,
  [string]$BuildVersion = "",
  [string]$UpdateRepository = ""
)

$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $repoRoot

$resourceMonitorExe = Join-Path $repoRoot "native\resource-monitor\target\x86_64-pc-windows-msvc\release\t3-resource-monitor.exe"

if (-not $SkipResourceMonitor) {
  Write-Host "[build-win-local] Building resource monitor..."
  cargo build --locked --release --target x86_64-pc-windows-msvc --manifest-path native/resource-monitor/Cargo.toml
  if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
  }
}

if (-not (Test-Path $resourceMonitorExe)) {
  throw "Missing resource monitor binary at $resourceMonitorExe. Rerun without -SkipResourceMonitor."
}

$env:T3CODE_DESKTOP_REUSE_RESOURCE_MONITOR = "1"
$env:T3CODE_DESKTOP_UNTRUSTED_BUNDLE = "true"
if (-not [string]::IsNullOrWhiteSpace($UpdateRepository)) {
  $env:T3CODE_DESKTOP_UPDATE_REPOSITORY = $UpdateRepository
}

$buildArgs = @(
  "scripts/build-desktop-artifact.ts",
  "--platform", "win",
  "--target", "nsis",
  "--arch", "x64"
)
if (-not [string]::IsNullOrWhiteSpace($BuildVersion)) {
  $buildArgs += @("--build-version", $BuildVersion)
}
if ($SkipBuild) {
  $buildArgs += "--skip-build"
}

Write-Host "[build-win-local] Building Windows x64 NSIS installer..."
node @buildArgs
if ($LASTEXITCODE -ne 0) {
  exit $LASTEXITCODE
}

$installer = Get-ChildItem (Join-Path $repoRoot "release") -Filter "*.exe" |
  Sort-Object LastWriteTime -Descending |
  Select-Object -First 1

if ($null -eq $installer) {
  throw "No .exe installer found in release/ after build."
}

$sizeMb = [math]::Round($installer.Length / 1MB, 1)
Write-Host "[build-win-local] Done: $($installer.FullName) ($sizeMb MB)"
