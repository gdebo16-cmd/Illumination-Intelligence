# Runs "suite rebuild" for the button in the app (apps/suite/core/suite/rebuild.ts): the same
# rebuild as typing it, with everything it prints saved to a log the page can show, and a small
# state file saying whether it is still going and how it ended.
param(
  [Parameter(Mandatory = $true)][string]$Log,
  [Parameter(Mandatory = $true)][string]$State
)
$ErrorActionPreference = 'Continue'
function Save-State([string]$status, [int]$code) {
  $now = (Get-Date).ToUniversalTime().ToString('o')
  $started = if ($script:StartedAt) { $script:StartedAt } else { $now }
  $body = @{ status = $status; exitCode = $code; startedAt = $started; updatedAt = $now } | ConvertTo-Json -Compress
  [System.IO.File]::WriteAllText($State, $body, (New-Object System.Text.UTF8Encoding($false)))
}
$script:StartedAt = (Get-Date).ToUniversalTime().ToString('o')
Save-State 'running' 0
try {
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'suite.ps1') rebuild *>&1 |
    ForEach-Object { "$_" } | Out-File -LiteralPath $Log -Encoding utf8
  $code = $LASTEXITCODE
  if ($code -eq 0) { Save-State 'done' 0 } else { Save-State 'failed' $code }
} catch {
  "The rebuild could not run: $($_.Exception.Message)" | Out-File -LiteralPath $Log -Encoding utf8 -Append
  Save-State 'failed' 1
}
