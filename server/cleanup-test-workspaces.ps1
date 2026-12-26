param(
  [switch]$Apply,
  [ValidateRange(0, 3650)]
  [int]$OlderThanDays = 7
)

$ErrorActionPreference = 'Stop'
$serverRoot = (Resolve-Path -LiteralPath $PSScriptRoot).Path.TrimEnd('\')
$systemTempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
$cutoff = (Get-Date).AddDays(-$OlderThanDays)
$legacyPattern = '^\.tmp-[a-z0-9-]+-[A-Za-z0-9]{6}$'
$managedPattern = '^wartune-ultra-test-[a-z0-9-]+-[A-Za-z0-9]{6}$'
$candidates = @()

foreach ($entry in Get-ChildItem -LiteralPath $serverRoot -Directory -Force) {
  if ($entry.Name -cmatch $legacyPattern -and $entry.LastWriteTime -lt $cutoff) {
    $candidates += [PSCustomObject]@{ Entry = $entry; Root = $serverRoot; Kind = 'legacy server test workspace' }
  }
}

foreach ($entry in Get-ChildItem -LiteralPath $systemTempRoot -Directory -Force) {
  $isManagedWorkspace = $entry.Name -cmatch $managedPattern
  $isOldEnough = $entry.LastWriteTime -lt $cutoff
  $isPreserved = Test-Path -LiteralPath (Join-Path $entry.FullName '.keep-test-artifacts')
  if ($isManagedWorkspace -and $isOldEnough -and -not $isPreserved) {
    $candidates += [PSCustomObject]@{ Entry = $entry; Root = $systemTempRoot; Kind = 'managed test workspace' }
  }
}

if ($candidates.Count -eq 0) {
  Write-Output "No generated test workspaces older than $OlderThanDays day(s) were found."
  exit 0
}

$mode = if ($Apply) { 'APPLY' } else { 'DRY RUN' }
Write-Output "$mode`: $($candidates.Count) generated test workspace(s), cutoff $cutoff"
foreach ($candidate in $candidates) {
  $resolved = (Resolve-Path -LiteralPath $candidate.Entry.FullName).Path.TrimEnd('\')
  $rootPrefix = $candidate.Root.TrimEnd('\') + '\'
  if (-not $resolved.StartsWith($rootPrefix, [StringComparison]::OrdinalIgnoreCase)) {
    throw "Refusing path outside approved root: $resolved"
  }

  $bytes = (Get-ChildItem -LiteralPath $resolved -File -Force -Recurse -ErrorAction SilentlyContinue |
    Measure-Object -Property Length -Sum).Sum
  $sizeMb = [Math]::Round(([double]$bytes / 1MB), 2)
  Write-Output ("{0} | {1} MB | {2}" -f $candidate.Kind, $sizeMb, $resolved)

  if ($Apply) {
    Remove-Item -LiteralPath $resolved -Recurse -Force
  }
}

if (-not $Apply) {
  Write-Output 'Dry run only. Re-run with -Apply to remove listed generated workspaces.'
}
