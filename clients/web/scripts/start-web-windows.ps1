param([switch]$NoBrowser)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $projectRoot
try { $Host.UI.RawUI.WindowTitle = 'HentaiPark Web - starting' } catch {}

function Get-ListeningProcess([int]$port) {
    $pids = @(Get-NetTCPConnection -LocalAddress '127.0.0.1' -LocalPort $port -State Listen -ErrorAction SilentlyContinue |
        Select-Object -ExpandProperty OwningProcess -Unique)
    foreach ($ownerPid in $pids) {
        $process = Get-CimInstance Win32_Process -Filter ('ProcessId = ' + [int]$ownerPid) -ErrorAction SilentlyContinue
        if ($process) { $process }
        else { [pscustomobject]@{ ProcessId = [int]$ownerPid; CommandLine = '' } }
    }
}

function Test-PortAvailable([int]$port) {
    return $null -eq (Get-NetTCPConnection -LocalAddress '127.0.0.1' -LocalPort $port -State Listen -ErrorAction SilentlyContinue)
}

function Get-RandomAvailablePort {
    $random = [Random]::new()
    for ($attempt = 0; $attempt -lt 100; $attempt++) {
        $candidate = $random.Next(49152, 65536)
        if (Test-PortAvailable $candidate) { return $candidate }
    }
    throw 'Unable to find a free random port.'
}

function Test-ProjectDevProcess($process, [string]$scriptPath) {
    if ($process.Name -ine 'node.exe' -or !$process.CreationDate) { return $false }
    $commandLine = ([string]$process.CommandLine).Replace([char]47, [char]92)
    $pattern = '^\s*(?:"[^"]+"|\S+)\s+--env-file-if-exists=\.env\s+"' + [regex]::Escape($scriptPath) + '"\s*$'
    return $commandLine -match $pattern
}

function Resolve-ServicePort {
    $configuredPort = if ($env:PORT) { [int]$env:PORT } else { 8787 }
    $listeners = @(Get-ListeningProcess $configuredPort)
    if (!$listeners) { return $configuredPort }

    $expectedDevScript = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot 'dev-web.mjs'))
    $devProcesses = @($listeners | Where-Object { Test-ProjectDevProcess $_ $expectedDevScript })
    if ($devProcesses -and $devProcesses.Count -eq $listeners.Count) {
        $ids = ($devProcesses | ForEach-Object ProcessId) -join ', '
        $answer = Read-Host ('Port 127.0.0.1:' + $configuredPort + ' is in use by dev-web (PID ' + $ids + '). Stop it now? [Y/N]')
        if ($answer.ToLowerInvariant() -in @('y', 'yes')) {
            foreach ($process in $devProcesses) { Stop-Process -Id ([int]$process.ProcessId) -Force -ErrorAction SilentlyContinue }
            for ($attempt = 0; $attempt -lt 50 -and !(Test-PortAvailable $configuredPort); $attempt++) { Start-Sleep -Milliseconds 100 }
            if (Test-PortAvailable $configuredPort) { return $configuredPort }
            throw ('Port is still in use: 127.0.0.1:' + $configuredPort)
        }
        throw 'Startup cancelled.'
    }

    $answer = Read-Host ('Port 127.0.0.1:' + $configuredPort + ' is in use by another process. Use a random available port? [Y/N]')
    if ($answer.ToLowerInvariant() -notin @('y', 'yes')) { throw 'Startup cancelled.' }
    $port = Get-RandomAvailablePort
    Write-Host ('Using random port: ' + $port)
    return $port
}

Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
public sealed class WebServiceJob : IDisposable {
    [StructLayout(LayoutKind.Sequential)] struct Basic {
        public long ProcessTime, JobTime;
        public uint Flags;
        public UIntPtr MinWorkingSet, MaxWorkingSet;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint Priority, Scheduling;
    }
    [StructLayout(LayoutKind.Sequential)] struct Io {
        public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes;
    }
    [StructLayout(LayoutKind.Sequential)] struct Extended {
        public Basic Basic;
        public Io Io;
        public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
    }
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job, int kind, ref Extended info, uint size);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    IntPtr handle;
    public WebServiceJob() {
        handle = CreateJobObject(IntPtr.Zero, null);
        if (handle == IntPtr.Zero) throw new System.ComponentModel.Win32Exception();
        var info = new Extended(); info.Basic.Flags = 0x2000;
        if (!SetInformationJobObject(handle, 9, ref info, (uint)Marshal.SizeOf(info))) {
            Dispose(); throw new System.ComponentModel.Win32Exception();
        }
    }
    public void Attach(Process process) {
        if (!AssignProcessToJobObject(handle, process.Handle)) throw new System.ComponentModel.Win32Exception();
    }
    public void Dispose() { if (handle != IntPtr.Zero) { CloseHandle(handle); handle = IntPtr.Zero; } }
}
'@

$mutex = $null
$stopEvent = $null
$job = $null
$service = $null
$ownsMutex = $false
$servicePort = 8787
try {
    & node (Join-Path $PSScriptRoot 'check-env.mjs')
    if ($LASTEXITCODE -ne 0) { throw 'Environment check failed. See the error above.' }

    if (!(Test-Path -LiteralPath (Join-Path $projectRoot 'node_modules'))) {
        Write-Host '[HentaiPark] Installing dependencies via pnpm...' -ForegroundColor Cyan
        $savedHttpProxy = $env:HTTP_PROXY
        $savedHttpsProxy = $env:HTTPS_PROXY
        $appliedInstallProxy = $false
        try {
            if (!$env:HTTP_PROXY -and !$env:HTTPS_PROXY -and !$env:http_proxy -and !$env:https_proxy) {
                $detectedProxy = (& node --env-file-if-exists=.env (Join-Path $PSScriptRoot 'windows-proxy.mjs') --print 2>$null | Select-Object -First 1)
                if ($LASTEXITCODE -eq 0 -and $detectedProxy) {
                    $detectedProxy = $detectedProxy.Trim()
                    if ($detectedProxy) {
                        $env:HTTP_PROXY = $detectedProxy
                        $env:HTTPS_PROXY = $detectedProxy
                        $appliedInstallProxy = $true
                        Write-Host '[HentaiPark] Using detected HTTP proxy for dependency install.' -ForegroundColor DarkGray
                    }
                }
            }
            & cmd.exe /d /s /c 'pnpm install --frozen-lockfile'
            if ($LASTEXITCODE -ne 0) { throw 'pnpm install failed. See the error above.' }
        } finally {
            if ($appliedInstallProxy) {
                $env:HTTP_PROXY = $savedHttpProxy
                $env:HTTPS_PROXY = $savedHttpsProxy
            }
        }
    }

    $sha = [Security.Cryptography.SHA256]::Create()
    try { $identity = ([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($projectRoot.ToLowerInvariant())))).Replace('-', '') } finally { $sha.Dispose() }
    $mutex = [Threading.Mutex]::new($false, ('Local\HentaiParkWeb-' + $identity))
    $stopEvent = [Threading.EventWaitHandle]::new($false, [Threading.EventResetMode]::ManualReset, ('Local\HentaiParkWebStop-' + $identity))
    try { $ownsMutex = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $ownsMutex = $true }
    if (!$ownsMutex) {
        Write-Host 'Stopping the previous HentaiPark Web service for this project...'
        [void]$stopEvent.Set()
        try { $ownsMutex = $mutex.WaitOne(20000) } catch [Threading.AbandonedMutexException] { $ownsMutex = $true }
        if (!$ownsMutex) { throw 'Previous launcher did not stop. No unrelated process was terminated.' }
    }
    [void]$stopEvent.Reset()
    $servicePort = Resolve-ServicePort
    $env:PORT = [string]$servicePort
    & node (Join-Path $PSScriptRoot 'ensure-build.mjs')
    if ($LASTEXITCODE -ne 0) { throw 'Application build check failed. See the error above.' }
    $job = [WebServiceJob]::new()
    $info = [Diagnostics.ProcessStartInfo]::new()
    $info.FileName = (Get-Command node -CommandType Application | Select-Object -First 1).Source
    $info.WorkingDirectory = $projectRoot
    $info.Arguments = '--env-file-if-exists=.env "' + (Join-Path $PSScriptRoot 'start-web.mjs') + '" --windows-launcher'
    if (!$NoBrowser) { $info.Arguments += ' --open-browser' }
    $info.UseShellExecute = $false
    $info.RedirectStandardInput = $true
    $service = [Diagnostics.Process]::new()
    $service.StartInfo = $info
    [void]$service.Start()
    try { $job.Attach($service) } catch {
        Write-Host ('[Note] Running without nested Job Object binding: ' + $_.Exception.Message) -ForegroundColor DarkGray
    }
    try { $Host.UI.RawUI.WindowTitle = 'HentaiPark Web - service console' } catch {}
    while (!$service.WaitForExit(200)) {
        if ($stopEvent.WaitOne(0)) {
            Write-Host 'Shutting down the old service...'
            $service.StandardInput.WriteLine('shutdown')
            $service.StandardInput.Flush()
            if (!$service.WaitForExit(10000)) { Write-Host 'Shutdown deadline reached; releasing the service process tree.' }
            break
        }
    }
    if ($service.HasExited -and $service.ExitCode -ne 0) { throw ('Service exited with code ' + $service.ExitCode) }
} catch {
    if ($job) { $job.Dispose(); $job = $null }
    if ($ownsMutex) { $mutex.ReleaseMutex(); $ownsMutex = $false }
    Write-Host $_.Exception.Message -ForegroundColor Red
    [void](Read-Host 'Startup failed. Press Enter to close')
    exit 1
} finally {
    if ($job) { $job.Dispose() }
    if ($service) { $service.Dispose() }
    if ($ownsMutex) { $mutex.ReleaseMutex() }
    if ($stopEvent) { $stopEvent.Dispose() }
    if ($mutex) { $mutex.Dispose() }
}
