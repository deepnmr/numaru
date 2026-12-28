param([string]$Scenario)
$ErrorActionPreference = 'Stop'
$win = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
"Windows: $($win.ProductName) $($win.CurrentBuild).$($win.UBR) $env:PROCESSOR_ARCHITECTURE PowerShell=$($PSVersionTable.PSVersion) elevated=$admin"
if ($admin -or ![Environment]::UserInteractive -or (Get-Process -Id $PID).SessionId -eq 0) { throw 'Need a limited interactive user' }

$node=(Get-PSDrive -PSProvider FileSystem | ForEach-Object { $_.Root+'node.exe' } | Where-Object { Test-Path $_ } | Select-Object -First 1)
if (!$node) { throw 'Test CD not mounted' }
$env:NODE_NO_WARNINGS='1'
try {
    & $node (Join-Path (Split-Path $node) 'test\screen\conformance.mjs') win32 "$PSHOME\powershell.exe" -NoProfile -NonInteractive -File "$pwd\helper.ps1" 2>&1 | ForEach-Object { "$_" }
    exit $LASTEXITCODE
} catch { $_.Exception.Message; exit 1 }
