<#
.SYNOPSIS
Builds PulpPark Tauri v2 Android APK(s) from clients/web/src-tauri.

.EXAMPLE
.\clients\web\scripts\build-tauri-android.ps1
.\clients\web\scripts\build-tauri-android.ps1 -Targets @("aarch64", "x86_64")
#>
param(
    [string[]]$Targets = @("aarch64", "x86_64"),
    [string]$OutDir = "",
    [switch]$DebugBuild
)

$ErrorActionPreference = "Stop"

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..\..")).Path
$webRoot = Join-Path $repoRoot "clients\web"
if (-not $OutDir) {
    $OutDir = Join-Path $repoRoot "test\release"
}

$sdk = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { Join-Path $env:LOCALAPPDATA "Android\Sdk" }
if (-not (Test-Path $sdk)) {
    throw "Android SDK not found at $sdk. Set ANDROID_HOME first."
}

$ndkRoot = Join-Path $sdk "ndk"
$ndk = if ($env:NDK_HOME -and (Test-Path $env:NDK_HOME)) {
    $env:NDK_HOME
} else {
    Get-ChildItem $ndkRoot -Directory | Sort-Object Name -Descending | Select-Object -First 1 -ExpandProperty FullName
}
if (-not $ndk -or -not (Test-Path $ndk)) {
    throw "Android NDK not found under $ndkRoot."
}

$toolchain = Join-Path $ndk "toolchains\llvm\prebuilt\windows-x86_64\bin"
$sysroot = (Join-Path $ndk "toolchains\llvm\prebuilt\windows-x86_64\sysroot").Replace('\', '/')
$clangExe = Join-Path $toolchain "clang.exe"
$resDir = (& $clangExe -print-resource-dir).Trim().Replace('\', '/')

$env:ANDROID_HOME = $sdk
$env:NDK_HOME = $ndk
$env:CLANG_PATH = $clangExe
if (-not $env:JAVA_HOME) {
    $jdk = Get-ChildItem "C:\Program Files\Eclipse Adoptium" -Directory -ErrorAction SilentlyContinue | Sort-Object Name -Descending | Select-Object -First 1 -ExpandProperty FullName
    if ($jdk) { $env:JAVA_HOME = $jdk }
}
if ($env:JAVA_HOME) {
    $env:PATH = "$env:JAVA_HOME\bin;$toolchain;$env:PATH"
} else {
    $env:PATH = "$toolchain;$env:PATH"
}

$abiMap = @{
    "aarch64" = @{ triple = "aarch64-linux-android"; prefix = "aarch64-linux-android24" }
    "armv7"   = @{ triple = "armv7-linux-androideabi"; prefix = "armv7a-linux-androideabi24" }
    "i686"    = @{ triple = "i686-linux-android"; prefix = "i686-linux-android24" }
    "x86_64"  = @{ triple = "x86_64-linux-android"; prefix = "x86_64-linux-android24" }
}

foreach ($t in $Targets) {
    $info = $abiMap[$t]
    if (-not $info) { throw "Unsupported target: $t" }
    $key = $info.triple.Replace("-", "_")
    $upper = $key.ToUpperInvariant()
    $clangCmd = Join-Path $toolchain ($info.prefix + "-clang.cmd")
    [Environment]::SetEnvironmentVariable("CC_$key", $clangCmd)
    [Environment]::SetEnvironmentVariable("AR_$key", (Join-Path $toolchain "llvm-ar.exe"))
    [Environment]::SetEnvironmentVariable("CARGO_TARGET_${upper}_LINKER", $clangCmd)
    [Environment]::SetEnvironmentVariable("CARGO_TARGET_${upper}_RUSTFLAGS", "-C link-arg=-Wl,-z,max-page-size=16384")
    [Environment]::SetEnvironmentVariable("BINDGEN_EXTRA_CLANG_ARGS_$key", "--target=$($info.prefix) --sysroot=`"$sysroot`" -resource-dir=`"$resDir`"")
}

$argsList = @("dlx", "@tauri-apps/cli@2", "android", "build", "--apk", "--ci")
if ($DebugBuild) { $argsList += "--debug" }
foreach ($t in $Targets) {
    $argsList += "--target"
    $argsList += $t
}

Push-Location $webRoot
try {
    & pnpm @argsList
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
    Pop-Location
}

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$apkRoot = Join-Path $webRoot "src-tauri\gen\android\app\build\outputs\apk"
$apks = Get-ChildItem $apkRoot -Recurse -Filter "*.apk" | Where-Object { $_.Name -notmatch "unsigned" }
foreach ($apk in $apks) {
    Write-Host "Built APK: $($apk.FullName) ($([math]::Round($apk.Length / 1MB, 2)) MB)"
}
