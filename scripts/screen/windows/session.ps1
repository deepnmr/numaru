# Disposable evaluation VM only. No trigger, credentials or persistent service.
param([Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{32}$')][string]$Run,[switch]$Worker)
$ErrorActionPreference='Stop'
Set-Location -LiteralPath $PSScriptRoot
$report=Join-Path $PSScriptRoot "$Run.txt"
$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
function Report([string]$value) {
    [IO.File]::WriteAllText("$report.partial",$value)
    [IO.File]::Move("$report.partial",$report)
}
try {
    if ($Worker) {
        if (!$identity.IsSystem -or (Get-Process -Id $PID).SessionId -ne 0) { throw 'Not SYSTEM in session zero' }
        . .\desktop.ps1
        Add-Type -Path .\client.cs -ReferencedAssemblies System.dll,System.Core.dll,System.Web.Extensions.dll,System.Windows.Forms.dll,System.Drawing.dll
        $channel=[Client]::new((Join-Path $PSScriptRoot 'helper.ps1'),$false)
        try {
            if ($channel.child.SessionId -ne 0) { throw 'Helper is not in session zero' }
            $hello=$channel.Call('hello','{"clientBuild":"1","platform":"win32"}')|ConvertFrom-Json
            $probe=$channel.Call('probe','{}')|ConvertFrom-Json
            if (!$hello.ok -or !$probe.ok -or $probe.data.blockedReason -ne 'SessionZero') { throw 'Missing SessionZero diagnosis' }
            $target=[IO.File]::ReadAllText((Join-Path $PSScriptRoot "$Run.json"))|ConvertFrom-Json
            $evidence=Assert-Blocked $channel SessionZero $target
            [void]$channel.Call('close','{}')
        } finally { $channel.Dispose() }
        Report "SYSTEM session=0 $evidence"
    } else {
        if (!([Security.Principal.WindowsPrincipal]$identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Not an elevated test administrator' }
        $name="NumaruDesktop-$Run"
        $argsForWorker='-NoProfile -NonInteractive -File "'+$PSCommandPath+'" -Run '+$Run+' -Worker'
        $action=New-ScheduledTaskAction -Execute "$PSHOME\powershell.exe" -Argument $argsForWorker -WorkingDirectory $PSScriptRoot
        $principal=New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount
        $settings=New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Seconds 25)
        [void](Register-ScheduledTask -TaskName $name -Action $action -Principal $principal -Settings $settings)
        try {
            Start-ScheduledTask -TaskName $name
            $clock=[Diagnostics.Stopwatch]::StartNew()
            $watch=[IO.FileSystemWatcher]::new($PSScriptRoot,"$Run.txt")
            try {
                while (!(Test-Path -LiteralPath $report)) {
                    if ($clock.ElapsedMilliseconds -gt 22000) { throw 'No session-zero task result' }
                    [void]$watch.WaitForChanged('All',250)
                }
            } finally { $watch.Dispose() }
        } finally { Unregister-ScheduledTask -TaskName $name -Confirm:$false }
    }
} catch {
    if (!(Test-Path -LiteralPath $report)) { Report "NOT-VERIFIED: session 0: $($_.Exception.Message)" }
    exit 1
}
