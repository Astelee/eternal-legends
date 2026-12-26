param([switch]$Supervisor)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$pinnedNodePath = Join-Path $env:LOCALAPPDATA 'Programs/NodeJS/26.13.1/node.exe'
if (Test-Path -LiteralPath $pinnedNodePath -PathType Leaf) {
  $nodePath = $pinnedNodePath
} else {
  $nodeCommand = Get-Command node -ErrorAction Stop
  $nodePath = $nodeCommand.Source
}
$realmConfig = Join-Path $PSScriptRoot 'realms.local.json'
$supervisorLog = Join-Path $PSScriptRoot 'local-realms-supervisor.log'

function Write-SupervisorLog([string]$Message) {
  $line = "$(Get-Date -Format o) $Message"
  Add-Content -LiteralPath $supervisorLog -Value $line
}

function Test-LoopbackPortAvailable([int]$Port) {
  $listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, $Port)
  try { $listener.Start(); return $true }
  catch { return $false }
  finally { $listener.Stop() }
}

function Assert-LocalPortsAvailable {
  foreach ($port in @(8899, 8900, 8901, 8080, 8081)) {
    if (-not (Test-LoopbackPortAvailable $port)) {
      throw "Port $port is already in use. Stop the existing local realm process, then run this script again. No running process was stopped by this script."
    }
  }
}

function New-LocalToken {
  $bytes = New-Object byte[] 32
  $generator = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  try { $generator.GetBytes($bytes) }
  finally { $generator.Dispose() }
  return [Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')
}

function Start-LocalNodeProcess([string]$Name, [string]$Script, [hashtable]$Environment) {
  $previousValues = @{}
  foreach ($key in $Environment.Keys) {
    $previousValues[$key] = [Environment]::GetEnvironmentVariable($key, 'Process')
    Set-Item -Path "Env:$key" -Value ([string]$Environment[$key])
  }
  try {
    $stdout = Join-Path $PSScriptRoot "$Name.stdout.log"
    $stderr = Join-Path $PSScriptRoot "$Name.stderr.log"
    return Start-Process -FilePath $nodePath -ArgumentList @($Script) -WorkingDirectory $root `
      -WindowStyle Hidden -RedirectStandardOutput $stdout -RedirectStandardError $stderr -PassThru
  }
  finally {
    foreach ($key in $Environment.Keys) {
      if ($null -eq $previousValues[$key]) { Remove-Item -Path "Env:$key" -ErrorAction SilentlyContinue }
      else { Set-Item -Path "Env:$key" -Value $previousValues[$key] }
    }
  }
}

if (-not $Supervisor) {
  Assert-LocalPortsAvailable
  $powershellPath = (Get-Process -Id $PID).Path
  $arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Supervisor"
  $processInfo = Start-Process -FilePath $powershellPath -ArgumentList $arguments -WorkingDirectory $root `
    -WindowStyle Hidden -RedirectStandardOutput (Join-Path $PSScriptRoot 'local-realms-supervisor.stdout.log') `
    -RedirectStandardError (Join-Path $PSScriptRoot 'local-realms-supervisor.stderr.log') -PassThru
  Write-Output "Cross-server supervisor: PID $($processInfo.Id)"
  Write-Output 'Starting the coordinator first, then RageZone and RageZone1. Closing the coordinator stops both realms.'
  exit 0
}

$coordinator = $null
$rageZone = $null
$rageZone1 = $null
$startupComplete = $false

try {
  Assert-LocalPortsAvailable
  Write-SupervisorLog "Using Node.js $(& $nodePath -v) at $nodePath."

  $rageZoneToken = New-LocalToken
  $rageZone1Token = New-LocalToken
  $coordinatorShutdownToken = New-LocalToken
  $rageZoneShutdownToken = New-LocalToken
  $rageZone1ShutdownToken = New-LocalToken
  $tokenMap = @{ ragezone = $rageZoneToken; ragezone1 = $rageZone1Token } | ConvertTo-Json -Compress
  $coordinatorEnvironment = @{
    WARTUNE_REALM_CONFIG_FILE = $realmConfig
    WARTUNE_COORDINATOR_HOST = '127.0.0.1'
    WARTUNE_COORDINATOR_PORT = '8900'
    WARTUNE_COORDINATOR_DATA_FILE = (Join-Path $PSScriptRoot 'data/interrealm.sqlite')
    WARTUNE_COORDINATOR_REALM_TOKENS = $tokenMap
    WARTUNE_COORDINATOR_SHUTDOWN_TOKEN = $coordinatorShutdownToken
  }
  $coordinator = Start-LocalNodeProcess 'interrealm-coordinator' 'server/interrealm-coordinator.js' $coordinatorEnvironment
  Write-SupervisorLog "Cross-server coordinator started (PID $($coordinator.Id)). Waiting for health."

  $deadline = [DateTime]::UtcNow.AddSeconds(10)
  $health = $null
  do {
    Start-Sleep -Milliseconds 200
    try { $health = Invoke-RestMethod -Uri 'http://127.0.0.1:8900/health' -TimeoutSec 1 }
    catch { $health = $null }
    if ($coordinator.HasExited) { throw 'The cross-server coordinator exited during startup.' }
  } while ((-not $health -or -not $health.ok) -and [DateTime]::UtcNow -lt $deadline)
  if (-not $health -or -not $health.ok) { throw 'The cross-server coordinator did not become healthy.' }

  $rageZoneEnvironment = @{
    CLIENT_PROTOCOL_VERSION = '4.2.0.0'
    CLIENT_ASSET_VERSION = '4.2.1.0'
    LOCAL_GEM_MAZE_TEST_MODE = '0'
    WARTUNE_REALM_CONFIG_FILE = $realmConfig
    WARTUNE_REALM_MODE = 'multi'
    WARTUNE_REALM_ID = 'ragezone'
    WARTUNE_HOST = '127.0.0.1'
    WARTUNE_PORT = '8899'
    WARTUNE_ADMIN_PORT = '8080'
    WARTUNE_DATA_DIR = (Join-Path $PSScriptRoot 'data')
    WARTUNE_LOG_DIR = (Join-Path $PSScriptRoot 'logs')
    WARTUNE_COORDINATOR_URL = 'http://127.0.0.1:8900'
    WARTUNE_INTERREALM_TOKEN = $rageZoneToken
    WARTUNE_SUPERVISOR_SHUTDOWN_TOKEN = $rageZoneShutdownToken
  }
  $rageZone1Environment = @{
    CLIENT_PROTOCOL_VERSION = '4.2.0.0'
    CLIENT_ASSET_VERSION = '4.2.1.0'
    LOCAL_GEM_MAZE_TEST_MODE = '0'
    WARTUNE_REALM_CONFIG_FILE = $realmConfig
    WARTUNE_REALM_MODE = 'multi'
    WARTUNE_REALM_ID = 'ragezone1'
    WARTUNE_HOST = '127.0.0.1'
    WARTUNE_PORT = '8901'
    WARTUNE_ADMIN_PORT = '8081'
    WARTUNE_DATA_DIR = (Join-Path $PSScriptRoot 'data')
    WARTUNE_LOG_DIR = (Join-Path $PSScriptRoot 'logs/ragezone1')
    WARTUNE_COORDINATOR_URL = 'http://127.0.0.1:8900'
    WARTUNE_INTERREALM_TOKEN = $rageZone1Token
    WARTUNE_SUPERVISOR_SHUTDOWN_TOKEN = $rageZone1ShutdownToken
  }

  $rageZone = Start-LocalNodeProcess 'ragezone' 'server/index.js' $rageZoneEnvironment
  $rageZone1 = Start-LocalNodeProcess 'ragezone1' 'server/index.js' $rageZone1Environment
  Start-Sleep -Milliseconds 700
  foreach ($processInfo in @($coordinator, $rageZone, $rageZone1)) {
    if ($processInfo.HasExited) { throw "A local realm process exited during startup (PID $($processInfo.Id)). Check its matching server log." }
  }

  $startupComplete = $true
  Write-SupervisorLog "RageZone started (PID $($rageZone.Id)); RageZone1 started (PID $($rageZone1.Id))."
  Write-SupervisorLog 'RageZone keeps game.sqlite; RageZone1 uses main1.sqlite. RageZone1 is preferred for hosting, with RageZone as pre-start fallback.'
  Write-SupervisorLog 'Monitoring all processes. If the coordinator or either realm exits, the other local processes will be stopped.'

  while (-not $coordinator.HasExited -and -not $rageZone.HasExited -and -not $rageZone1.HasExited) {
    Start-Sleep -Seconds 1
  }

  if ($coordinator.HasExited) { Write-SupervisorLog 'Cross-server coordinator closed; shutting down both realm servers.' }
  elseif ($rageZone.HasExited) { Write-SupervisorLog 'RageZone closed unexpectedly; shutting down the local cluster.' }
  else { Write-SupervisorLog 'RageZone1 closed unexpectedly; shutting down the local cluster.' }
}
catch {
  Write-SupervisorLog "Startup or monitoring error: $($_.Exception.Message)"
}
finally {
  $shutdownTargets = @(
    @{ Process = $rageZone; Uri = 'http://127.0.0.1:8899/internal/shutdown'; Token = $rageZoneShutdownToken },
    @{ Process = $rageZone1; Uri = 'http://127.0.0.1:8901/internal/shutdown'; Token = $rageZone1ShutdownToken },
    @{ Process = $coordinator; Uri = 'http://127.0.0.1:8900/internal/shutdown'; Token = $coordinatorShutdownToken }
  )
  foreach ($target in $shutdownTargets) {
    if ($target.Process -and -not $target.Process.HasExited -and $target.Token) {
      try {
        Invoke-RestMethod -Uri $target.Uri -Method Post -Headers @{ Authorization = "Bearer $($target.Token)" } -TimeoutSec 1 | Out-Null
      } catch {}
    }
  }
  $shutdownDeadline = [DateTime]::UtcNow.AddSeconds(4)
  do {
    $running = @($shutdownTargets | Where-Object { $_.Process -and -not $_.Process.HasExited })
    if (-not $running.Count) { break }
    Start-Sleep -Milliseconds 200
  } while ([DateTime]::UtcNow -lt $shutdownDeadline)
  foreach ($target in $shutdownTargets) {
    if ($target.Process -and -not $target.Process.HasExited) {
      Stop-Process -Id $target.Process.Id -Force -ErrorAction SilentlyContinue
    }
  }
}

if ($startupComplete) { Write-SupervisorLog 'Local multi-realm cluster stopped.' }
