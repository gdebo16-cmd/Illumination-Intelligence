# tools/suite/suite.ps1 - the ONE way to run the live app (port 3000). Use it through suite.cmd
# in the top folder:
#
#   suite status     what is running, and from which build
#   suite start      make sure the app is running (starts the supervisor, which starts the app)
#   suite stop       stop the app and keep it stopped
#   suite restart    stop the app and let the supervisor start it again
#   suite rebuild    build the current code next to the running app, then switch to it.
#                    If the build fails, the old app keeps running. If the new one does not
#                    answer, it switches back.
#   suite rollback   go back to the build that was live before the last rebuild
#   suite setup      one time: retire the old supervisor in AppData and start this one
#
# "supervisor" is not for typing: it is the background loop that restarts the app if it stops.
# It never builds. Only "rebuild" (and the Flicker restart, apps/suite/scripts/prod-restart.ps1)
# builds, and always into the build folder that is not live. See common.ps1.
#
# Plain ASCII on purpose: Windows PowerShell misreads other characters in a script with no BOM.

param([Parameter(Position = 0)][string]$Command = 'status')

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'common.ps1')
New-Item -ItemType Directory -Force -Path $SuiteLogs | Out-Null

function Note([string]$m) {
  Add-Content -LiteralPath $SuiteSupervisorLog -Value ("{0:yyyy-MM-dd HH:mm:ss} {1}" -f (Get-Date), $m)
}

function Start-SuiteSupervisor {
  if ((Get-SuiteSupervisors).Count -gt 0) { return }
  $arguments = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', "`"$PSCommandPath`"", 'supervisor')
  Start-Process -FilePath 'powershell.exe' -ArgumentList $arguments -WindowStyle Hidden | Out-Null
  Start-Sleep -Seconds 2
}

function Show-Status {
  $live = Get-SuiteLiveDir
  $serverPid = Get-SuiteServerPid
  $supervisors = Get-SuiteSupervisors
  $branch = ''
  try { $branch = (& git -C $SuiteRepo rev-parse --abbrev-ref HEAD 2>$null) } catch { }
  Write-Host ''
  Write-Host "Illumination suite"
  if ($serverPid) { Write-Host "  App:         running on port $SuitePort (process $serverPid)" }
  else { Write-Host "  App:         NOT running on port $SuitePort" }
  if (Test-SuiteBuild $live) {
    $built = (Get-Item -LiteralPath (Join-Path $SuiteApp (Join-Path $live 'BUILD_ID'))).LastWriteTime
    Write-Host ("  Live build:  {0}, built {1:yyyy-MM-dd HH:mm}" -f $live, $built)
  } else { Write-Host "  Live build:  none yet. Run: suite rebuild" }
  $old = @($supervisors | Where-Object { $_.CommandLine -like '*suite-supervisor.ps1*' -and $_.CommandLine -notlike '*suite.ps1*' })
  if ($supervisors.Count -eq 0) { Write-Host "  Supervisor:  not running. Run: suite start" }
  else { Write-Host "  Supervisor:  running ($($supervisors.Count))" }
  if (Test-Path -LiteralPath $SuiteStopFlag) { Write-Host "  Held:        stopped on purpose (suite stop). Run: suite start" }
  if ($branch) { Write-Host "  Code branch: $branch" }
  Write-Host "  Logs:        $SuiteLogs"
  Write-Host ''
}

switch ($Command.ToLower()) {

  'status' { Show-Status }

  'start' {
    Remove-Item -LiteralPath $SuiteStopFlag -ErrorAction SilentlyContinue
    Start-SuiteSupervisor
    if (-not (Test-SuiteBuild (Get-SuiteLiveDir))) { Write-Host 'There is no finished build yet. Run: suite rebuild'; Show-Status; break }
    Write-Host 'Waiting for the app to answer...'
    if (Wait-SuiteUp 120) { Write-Host 'The app is up.' } else { Write-Host "The app did not answer within 2 minutes. See $SuiteProdLog" }
    Show-Status
  }

  'stop' {
    Set-Content -LiteralPath $SuiteStopFlag -Value (Get-Date).ToString('o') -Encoding ASCII
    if (Stop-SuiteServer) { Write-Host 'The app is stopped and will stay stopped until: suite start' }
    else { Write-Host "Something is still listening on port $SuitePort. Try again from a PowerShell opened as administrator." }
    Show-Status
  }

  'restart' {
    Remove-Item -LiteralPath $SuiteStopFlag -ErrorAction SilentlyContinue
    if (-not (Stop-SuiteServer)) { Write-Host "Could not stop what is on port $SuitePort. Try from a PowerShell opened as administrator."; break }
    Start-SuiteSupervisor
    Write-Host 'Waiting for the app to come back...'
    if (Wait-SuiteUp 150) { Write-Host 'The app is back up.' } else { Write-Host "The app did not answer within 2.5 minutes. See $SuiteProdLog" }
    Show-Status
  }

  'rebuild' {
    $target = Get-SuiteNextDir
    $before = Get-SuiteLiveDir
    Write-Host "Building into $target. The running app (on $before) is not touched. This takes a few minutes..."
    # Each build leaves a "types" folder listing the pages it had. The build's type check reads
    # every build folder's list (tsconfig.json), so a list from before a page was removed makes
    # the new build fail. Only the type check reads these: the running app does not.
    foreach ($dir in @('.next', '.next-check', '.next-a', '.next-b')) {
      if ($dir -eq $target) { continue }
      $stale = Join-Path $SuiteApp (Join-Path $dir 'types')
      if (Test-Path -LiteralPath $stale) { Remove-Item -LiteralPath $stale -Recurse -Force -ErrorAction SilentlyContinue }
    }
    $env:SUITE_DIST_DIR = $target
    $build =Start-Process -FilePath 'cmd.exe' -ArgumentList "/d /c npm run build > `"$SuiteBuildLog`" 2>&1" -WorkingDirectory $SuiteApp -WindowStyle Hidden -PassThru
    $null = $build.Handle
    $build.WaitForExit()
    if ($build.ExitCode -ne 0 -or -not (Test-SuiteBuild $target)) {
      Write-Host ''
      Write-Host 'The build FAILED. Nothing was switched: the app keeps running the old build.'
      Write-Host "The end of the build log ($SuiteBuildLog):"
      Get-Content -LiteralPath $SuiteBuildLog -Tail 30 -ErrorAction SilentlyContinue
      exit 1
    }
    Write-Host 'Build finished. Switching the app to it...'
    Set-SuiteLiveDir $target
    Remove-Item -LiteralPath $SuiteStopFlag -ErrorAction SilentlyContinue
    $null = Stop-SuiteServer
    Start-SuiteSupervisor
    if (Wait-SuiteUp 150) { Write-Host 'The app is up on the new build.'; Show-Status; break }
    Write-Host 'The new build did not answer. Switching back to the previous one...'
    Set-SuiteLiveDir $before
    $null = Stop-SuiteServer
    if (Wait-SuiteUp 150) { Write-Host "Back on the previous build. See $SuiteProdLog for why the new one failed." }
    else { Write-Host "The app is not answering. See $SuiteProdLog" }
    Show-Status
    exit 1
  }

  'rollback' {
    $previous = Read-SuitePointer $SuitePreviousPointer
    if (-not $previous -or -not (Test-SuiteBuild $previous)) { Write-Host 'There is no previous build to go back to.'; break }
    Write-Host "Switching back to $previous..."
    Set-SuiteLiveDir $previous
    $null = Stop-SuiteServer
    Start-SuiteSupervisor
    if (Wait-SuiteUp 150) { Write-Host 'The app is up on the previous build.' } else { Write-Host "The app did not answer. See $SuiteProdLog" }
    Show-Status
  }

  'setup' {
    # 1. The old supervisor in AppData is started at sign-in by something outside this repo. Keep
    #    that starter working, but make the file it runs hand over to this script.
    $oldFile = Join-Path $SuiteHome 'suite-supervisor.ps1'
    $keep = Join-Path $SuiteHome 'suite-supervisor.original.ps1'
    if ((Test-Path -LiteralPath $oldFile) -and -not (Test-Path -LiteralPath $keep)) { Copy-Item -LiteralPath $oldFile -Destination $keep }
    $handover = @(
      '# Replaced by "suite setup" (Project Twilight). The supervisor now lives in the repo.',
      '# The original is kept beside this file as suite-supervisor.original.ps1.',
      "& '$PSCommandPath' supervisor"
    )
    New-Item -ItemType Directory -Force -Path $SuiteHome | Out-Null
    Set-Content -LiteralPath $oldFile -Value $handover -Encoding ASCII
    Write-Host 'Sign-in now starts the supervisor from the repo.'

    # 2. Stop any supervisor that is running now (old or new), then start this one.
    $running = Get-SuiteSupervisors
    foreach ($s in $running) { Stop-SuiteTree ([int]$s.ProcessId) }
    Start-Sleep -Seconds 2
    if ((Get-SuiteSupervisors).Count -gt 0) {
      Write-Host 'The old supervisor could not be stopped. Open PowerShell as administrator and run: suite setup'
      break
    }
    Remove-Item -LiteralPath $SuiteStopFlag -ErrorAction SilentlyContinue
    Start-SuiteSupervisor
    Start-Sleep -Seconds 3
    if ((Get-SuiteSupervisors).Count -gt 0) { Write-Host 'The new supervisor is running.' }
    else { Write-Host "The new supervisor did not stay running. See $SuiteSupervisorLog" }
    Show-Status
  }

  'supervisor' {
    $mutex = New-Object System.Threading.Mutex($false, 'Global\IlluminationSuiteSupervisor')
    $mine = $false
    try { $mine = $mutex.WaitOne(0) }
    catch {
      # The last supervisor was stopped while holding the lock: it is ours now.
      if ($_.Exception.GetBaseException() -is [System.Threading.AbandonedMutexException]) { $mine = $true } else { throw }
    }
    if (-not $mine) { exit }   # another supervisor is already running
    Note 'supervisor started (repo version: starts the app, never builds)'
    $fails = 0
    $said = ''
    while ($true) {
      try {
        if (Get-SuiteServerPid) { $said = ''; Start-Sleep -Seconds 15; continue }
        if (Test-Path -LiteralPath $SuiteStopFlag) {
          if ($said -ne 'held') { Note 'app is stopped on purpose (suite stop); waiting'; $said = 'held' }
          Start-Sleep -Seconds 15; continue
        }
        $live = Get-SuiteLiveDir
        if (-not (Test-SuiteBuild $live)) {
          if ($said -ne 'nobuild') { Note "no finished build in $live; waiting (run: suite rebuild)"; $said = 'nobuild' }
          Start-Sleep -Seconds 30; continue
        }
        $said = ''
        Note "port $SuitePort free, starting the app from $live"
        $env:SUITE_DIST_DIR = $live
        $p = Start-Process -FilePath 'cmd.exe' -ArgumentList "/c npm run start > `"$SuiteProdLog`" 2>&1" -WorkingDirectory $SuiteApp -WindowStyle Hidden -PassThru
        $null = $p.Handle
        $started = Get-Date
        $p.WaitForExit()
        $ran = ((Get-Date) - $started).TotalSeconds
        Note ("app exited (code {0}) after {1:N0}s" -f $p.ExitCode, $ran)
        if ($ran -lt 60) { $fails++ } else { $fails = 0 }
        Start-Sleep -Seconds ([int][Math]::Min(300, 10 * [Math]::Pow(2, [Math]::Min($fails, 5))))
      } catch {
        Note ("supervisor error: " + $_.Exception.Message)
        Start-Sleep -Seconds 30
      }
    }
  }

  default {
    Write-Host 'Usage: suite status | start | stop | restart | rebuild | rollback | setup'
  }
}
