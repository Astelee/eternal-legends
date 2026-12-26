param(
  [ValidateRange(5, 60)]
  [int]$TimeoutSeconds = 20
)

$ErrorActionPreference = 'Stop'

function Get-ListeningProcessId([int]$Port) {
  try {
    $listener = Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction Stop |
      Select-Object -First 1
    if ($listener) { return [int]$listener.OwningProcess }
  }
  catch { }
  return 0
}

function Get-InUsePorts {
  $result = @()
  foreach ($port in @(8899, 8900, 8901, 8080, 8081)) {
    if (Get-ListeningProcessId $port) { $result += $port }
  }
  return $result
}

$coordinatorPid = Get-ListeningProcessId 8900
$portsInUse = Get-InUsePorts
if (-not $coordinatorPid) {
  if ($portsInUse.Count -eq 0) {
    Write-Output 'The local server is already stopped.'
    return
  }
  throw "Server ports $($portsInUse -join ', ') are active, but there is no local cluster coordinator. No process was stopped; inspect the listener before stopping it."
}

$coordinator = Get-CimInstance Win32_Process -Filter "ProcessId=$coordinatorPid"
if (-not $coordinator -or $coordinator.CommandLine -notmatch 'server[/\\]interrealm-coordinator\.js') {
  throw "Port 8900 is owned by PID $coordinatorPid, which is not the expected local coordinator. No process was stopped."
}

$supervisor = Get-CimInstance Win32_Process -Filter "ProcessId=$($coordinator.ParentProcessId)"
$expectedSupervisor = Join-Path $PSScriptRoot 'run-local-realms.ps1'
if (
  -not $supervisor -or
  $supervisor.CommandLine -notmatch [regex]::Escape($expectedSupervisor) -or
  $supervisor.CommandLine -notmatch '\-Supervisor'
) {
  throw "The coordinator PID $coordinatorPid is not owned by this project's cluster supervisor. No process was stopped."
}

# The supervisor owns the private shutdown tokens. Stopping its coordinator
# causes its existing cleanup block to shut down both realms and itself.
Stop-Process -Id $coordinatorPid

$deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
do {
  Start-Sleep -Milliseconds 300
  $portsInUse = Get-InUsePorts
  if ($portsInUse.Count -eq 0) {
    Write-Output 'The local two-realm server stopped cleanly.'
    return
  }
} while ([DateTime]::UtcNow -lt $deadline)

throw "The cluster shutdown timed out. Ports still in use: $($portsInUse -join ', '). Check local-realms-supervisor.log."
