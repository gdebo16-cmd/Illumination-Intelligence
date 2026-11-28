# tools/suite/common.ps1 - shared settings and helpers for the "suite" command (suite.ps1) and for
# the Flicker restart script (apps/suite/scripts/prod-restart.ps1). Plain ASCII on purpose.
#
# How builds are kept: the live app never runs from the folder a build is being written to.
# There are two build folders, .next-a and .next-b. A small text file (apps/suite/data/live-build.txt)
# names the one the app runs from. A rebuild writes to the OTHER one and only switches the name
# when the build has finished. Before the first rebuild the app still runs from the old .next folder.

$SuiteRepo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$SuiteApp = Join-Path $SuiteRepo 'apps\suite'
$SuitePort = 3000
$SuiteHome = Join-Path $env:LOCALAPPDATA 'Illumination-Intelligence'
$SuiteLogs = Join-Path $SuiteHome 'logs'
$SuiteProdLog = Join-Path $SuiteLogs 'suite-prod.log'
$SuiteBuildLog = Join-Path $SuiteLogs 'suite-build.log'
$SuiteSupervisorLog = Join-Path $SuiteLogs 'suite-supervisor.log'
$SuiteStopFlag = Join-Path $SuiteHome 'suite-stopped.flag'
$SuiteLivePointer = Join-Path $SuiteApp 'data\live-build.txt'
$SuitePreviousPointer = Join-Path $SuiteApp 'data\previous-build.txt'

function Test-SuiteBuild([string]$dir) {
  return [bool]($dir -and (Test-Path -LiteralPath (Join-Path $SuiteApp (Join-Path $dir 'BUILD_ID'))))
}

function Read-SuitePointer([string]$file) {
  if (Test-Path -LiteralPath $file) {
    $name = ((Get-Content -LiteralPath $file -Raw) + '').Trim()
    if ($name -match '^\.next(-[ab])?$') { return $name }
  }
  return ''
}

# The build folder the live app runs from.
function Get-SuiteLiveDir {
  $name = Read-SuitePointer $SuiteLivePointer
  if ($name -and (Test-SuiteBuild $name)) { return $name }
  return '.next'
}

# The build folder the next rebuild writes to: whichever of the two is not live.
function Get-SuiteNextDir {
  if ((Get-SuiteLiveDir) -eq '.next-a') { return '.next-b' }
  return '.next-a'
}

# Make $dir the live build, remembering the one before it (for "suite rollback").
function Set-SuiteLiveDir([string]$dir) {
  $before = Get-SuiteLiveDir
  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $SuiteLivePointer) | Out-Null
  if ($before -ne $dir) { Set-Content -LiteralPath $SuitePreviousPointer -Value $before -Encoding ASCII }
  Set-Content -LiteralPath $SuiteLivePointer -Value $dir -Encoding ASCII
}

# The process listening on the app's port, or $null.
function Get-SuiteServerPid {
  $c = Get-NetTCPConnection -LocalPort $SuitePort -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($c) { return [int]$c.OwningProcess }
  return $null
}

# The supervisor's "npm run start" wrappers (cmd.exe whose command line names suite-prod.log).
function Get-SuiteServerWrappers {
  return @(Get-CimInstance Win32_Process -Filter "Name = 'cmd.exe'" |
    Where-Object { $_.CommandLine -and $_.CommandLine -like '*npm run start*' -and $_.CommandLine -like '*suite-prod.log*' })
}

# Running supervisors: this repo's and the old one in AppData. Never includes the caller.
function Get-SuiteSupervisors {
  return @(Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe'" |
    Where-Object {
      $_.CommandLine -and [int]$_.ProcessId -ne $PID -and
      ($_.CommandLine -like '*suite-supervisor.ps1*' -or $_.CommandLine -like '*suite.ps1* supervisor*')
    })
}

function Stop-SuiteTree([int]$processId) {
  Start-Process -FilePath 'taskkill.exe' -ArgumentList "/T /F /PID $processId" -WindowStyle Hidden -Wait
}

# Stop the live app (the wrapper and everything under it, then whatever still holds the port).
function Stop-SuiteServer {
  foreach ($w in (Get-SuiteServerWrappers)) { Stop-SuiteTree ([int]$w.ProcessId) }
  Start-Sleep -Seconds 1
  $left = Get-SuiteServerPid
  if ($left) { Stop-SuiteTree $left }
  $deadline = (Get-Date).AddSeconds(20)
  while ((Get-SuiteServerPid) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 500 }
  return -not (Get-SuiteServerPid)
}

# True once the app answers on its port.
function Wait-SuiteUp([int]$seconds) {
  $deadline = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $deadline) {
    try {
      $res = Invoke-WebRequest -Uri "http://127.0.0.1:$SuitePort/" -UseBasicParsing -TimeoutSec 10
      if ($res.StatusCode -eq 200) { return $true }
    } catch { }
    Start-Sleep -Seconds 3
  }
  return $false
}
