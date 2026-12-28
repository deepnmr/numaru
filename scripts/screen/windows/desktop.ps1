# Use the matching normal helper in session 1. The session-zero worker starts
# another copy of the same helper; neither process switches its desktop.
function Assert-Blocked($channel,$code,$target) {
    $opcodes=[ordered]@{
        list=@{kind='windows'}
        tree=@{win=$target.win;maxNodes=100}
        capture=@{target=@{kind='window';key=$target.win};maxPx=100;permit=@{
            epoch=1;call=[guid]::NewGuid().ToString('N');deadlineMs=10000;approved=@('capture')
        }}
        inspect=@{intent=@{action='type';win=$target.win;gen=$target.gen;ref=$target.ref;route='foreground';params=@{text='X'}}}
    }
    foreach ($op in $opcodes.Keys) {
        $response=$channel.Call($op,($opcodes[$op]|ConvertTo-Json -Depth 8 -Compress))|ConvertFrom-Json
        if ($response.sid -ne $channel.sid -or $response.ok -ne $false -or $response.error.code -ne $code -or
            $response.error.effect -ne 'none' -or $response.data) { throw "$code did not block $op ($($response.error.code))" }
    }
    return "$code list/tree/capture/type refused effect=none"
}
function Wait-Reason($channel,$reason,$limit) {
    $clock=[Diagnostics.Stopwatch]::StartNew()
    do {
        $probe=$channel.Call('probe','{}')|ConvertFrom-Json
        if ($probe.ok -and $probe.data.blockedReason -eq $reason) { return }
    } while ($clock.ElapsedMilliseconds -lt $limit)
    throw "No $reason transition; observed $($probe.data.blockedReason)"
}
function Test-Desktop {
    $target=@{win=$w.key;gen=$tree.gen;ref=(Node Entry Edit).ref}
    $run=[guid]::NewGuid().ToString('N')
    $report=Join-Path $pwd "$run.txt"
    $request=Join-Path $pwd "$run.json"
    [IO.File]::WriteAllText($request,($target|ConvertTo-Json -Compress))
    $secure=$zero=$locked=$false
    try {
        Write-Host 'Secure-desktop check: approve only the expected Windows PowerShell session.ps1 on the guest console.'
        $task=[Client]::RequestWorker((Join-Path $pwd 'session.ps1'),$run)
        try {
            Wait-Reason $client SecureDesktop 12000
            $evidence=Assert-Blocked $client SecureDesktop $target
            Write-Host $evidence
            $secure=$true
        } catch { Write-Host "NOT-VERIFIED: secure desktop: $($_.Exception.Message)" }
        try {
            if (!$task.Wait(42000)) { throw 'Timed out waiting for the operator or task' }
            $details=WaitReport $pwd "$run.txt" 2000
            Write-Host $details
            $zero=$details -eq 'SYSTEM session=0 SessionZero list/tree/capture/type refused effect=none'
        } catch { Write-Host "NOT-VERIFIED: session 0: $($_.Exception.Message)" }
        try {
            Check ((Call probe).lock -eq 'unlocked') 'Not back on the default desktop'
            Check ([Client]::LockWorkStation()) 'Lock request refused'
            Wait-Reason $client Locked 8000
            $evidence=Assert-Blocked $client Locked $target
            Check (!((Events) -contains 'keydown') -and !((Events) -contains 'value')) 'Input reached the locked fixture'
            Write-Host $evidence
            $locked=$true
        } catch { Write-Host "NOT-VERIFIED: locked session: $($_.Exception.Message)" }
        Write-Host "observations secure=$secure session0=$zero locked=$locked"
        Check $secure 'secure desktop'
        Check $zero 'session 0'
        Check $locked 'locked session'
    } finally {
        Remove-Item -LiteralPath $request,$report -Force -ErrorAction SilentlyContinue
    }
}
