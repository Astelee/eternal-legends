param(
  [ValidateRange(5, 120)]
  [int]$TimeoutSeconds = 30
)

$ErrorActionPreference = 'Stop'

function Get-LocalHealth([string]$Uri) {
  try { return Invoke-RestMethod -Uri $Uri -TimeoutSec 1 }
  catch { return $null }
}

function Get-ClusterHealth {
  $coordinator = Get-LocalHealth 'http://127.0.0.1:8900/health'
  $rageZone = Get-LocalHealth 'http://127.0.0.1:8899/health'
  $rageZone1 = Get-LocalHealth 'http://127.0.0.1:8901/health'
  return [pscustomobject]@{
    Coordinator = $coordinator
    RageZone = $rageZone
    RageZone1 = $rageZone1
  }
}

$health = Get-ClusterHealth
if (
  $health.Coordinator -and $health.Coordinator.onlineRealms -eq 2 -and
  $health.RageZone -and $health.RageZone.ok -and
  $health.RageZone1 -and $health.RageZone1.ok
) {
  Write-Output 'The local two-realm server is already healthy.'
  return
}

$portsInUse = @()
foreach ($port in @(8899, 8900, 8901, 8080, 8081)) {
  $client = [System.Net.Sockets.TcpClient]::new()
  try {
    $client.Connect('127.0.0.1', $port)
    $portsInUse += $port
  }
  catch { }
  finally { $client.Dispose() }
}

if ($portsInUse.Count -gt 0) {
  throw "Some server ports are already in use ($($portsInUse -join ', ')), but the full cluster is not healthy. Run stop-server.ps1 or inspect the server logs before starting again."
}

$runner = Join-Path $PSScriptRoot 'run-local-realms.ps1'
& $runner

$deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
do {
  Start-Sleep -Milliseconds 500
  $health = Get-ClusterHealth
  if (
    $health.Coordinator -and $health.Coordinator.onlineRealms -eq 2 -and
    $health.RageZone -and $health.RageZone.ok -and
    $health.RageZone1 -and $health.RageZone1.ok
  ) {
    Write-Output 'The local two-realm server is healthy: RageZone, RageZone1, and the coordinator are online.'
    return
  }
} while ([DateTime]::UtcNow -lt $deadline)

throw "The local two-realm server did not become healthy within $TimeoutSeconds seconds. Check local-realms-supervisor.log and the service logs in the server folder."
