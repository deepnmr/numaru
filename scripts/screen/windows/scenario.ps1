param([string]$Scenario)
$ErrorActionPreference = 'Stop'
$win = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
"Windows: $($win.ProductName) $($win.CurrentBuild).$($win.UBR) $env:PROCESSOR_ARCHITECTURE PowerShell=$($PSVersionTable.PSVersion) elevated=$admin"
if ($admin -or ![Environment]::UserInteractive -or (Get-Process -Id $PID).SessionId -eq 0) { throw 'Need a limited interactive user' }

function Check($ok,$why) { if (!$ok) { throw $why } }
function Call($op,$body=@{},$errorCode=$null) {
    $line = $client.Call($op,($body | ConvertTo-Json -Compress -Depth 12))
    if ($op -eq "commit") { Write-Host "receipt $line" }
    $reply = $line | ConvertFrom-Json
    Check ($reply.sid -eq $client.sid -and $reply.v -eq 1) 'Wrong session'
    if ($errorCode) {
        Check (!$reply.ok -and $reply.error.code -eq $errorCode) "$op expected $errorCode got $($line.Substring(0,[Math]::Min(400,$line.Length)))"
        Write-Host "$op refused: $errorCode"
        return $reply.error
    }
    Check $reply.ok "$op failed: $line"
    return $reply.data
}
function Permit([string[]]$approved=@()) {
    return @{epoch=1;call=[guid]::NewGuid().ToString('N');deadlineMs=30000;approved=$approved}
}
function Inspect($action,$node,$params=@{},$route='background') {
    Check ($node.ref -and $tree.gen) "Missing $action ref"
    return Call inspect @{intent=@{win=$w.key;gen=$tree.gen;ref=$node.ref;action=$action;route=$route;params=$params}}
}
function Commit($plan,[string[]]$approval=@(),$denial=$null) {
    $result=Call commit @{ticket=$plan.ticket;permit=(Permit $approval)} $denial
    if (!$denial) {
        Check ($result.observed -eq $plan.proof -and $result.restored -and $result.released) 'Receipt mismatch'
        if ($plan.route -eq 'background') { Check ($result.focusChanges -eq 0) 'Focus changed' }
        Write-Host ($result|ConvertTo-Json -Compress)
    }
    return $result
}
function Tree { return Call tree @{win=$w.key;maxNodes=500} }
function Node($label,$role=$null) {
    $nodes=@($tree.nodes|Where-Object { $_.name -eq $label -and (!$role -or $_.role -eq $role) })
    Check ($nodes.Count -eq 1) "Expected one $label; got $($nodes.Count)"
    return $nodes[0]
}
function Events { return @(Get-Content -LiteralPath $events) }
function WaitLog($pattern) {
    $watch=[IO.FileSystemWatcher]::new($pwd.Path,'events.txt')
    try {
        $clock=[Diagnostics.Stopwatch]::StartNew()
        while (!(Test-Path $events) -or !(Events | Where-Object { $_ -match $pattern })) {
            Check (!$app.HasExited -and $clock.ElapsedMilliseconds -lt 4000) "Missing event $pattern"
            [void]$watch.WaitForChanged('All',100)
        }
    } finally { $watch.Dispose() }
}
function Signal($name) {
    $event=[Threading.EventWaitHandle]::OpenExisting("Screen$name")
    try { [void]$event.Set() } finally { $event.Dispose() }
}
function Fixture($mode) {
    Remove-Item -Force $events -ErrorAction SilentlyContinue
    $script:app=Start-Process $exe -ArgumentList $mode,$client.child.Id -PassThru
    WaitLog '^ready$'
    $script:front=[Client]::GetForegroundWindow()
    $pair=(Events | Where-Object { $_ -like 'handles:*' } | Select-Object -First 1).Substring(8).Split(',')
    $index=if ($mode -in 'win-click','win-pointer','win-dpi','win-stop') {0} else {1}
    Check ($front.ToInt64() -eq [long]$pair[$index]) "Bad foreground $front; expected $($pair[$index])"
    $script:apps=Call list @{kind='apps'}
    $owner=$apps.items|Where-Object name -eq Fixture
    Check $owner.key 'No verified fixture identity'
    Check (!((Call list @{kind='windows'}).items | Where-Object app -eq $owner.key)) 'Unapproved window leaked'
    $script:list=Call list @{kind='windows';app=$owner.key}
    $script:w=$list.items | Where-Object name -eq 'Window under test'
    Check ($w -and $w.app -match '^win:Fixture.exe:') "Missing test app: $($list|ConvertTo-Json -Compress)"
    $script:tree=Tree
    Write-Host (Events)
    Write-Host "fixture nodes=$($tree.nodes.Count) roles=$((($tree.nodes | Select-Object -First 12).role) -join ',') foreground=$front"
}
function CloseFixture {
    if ($app -and !$app.HasExited) {
        try { Signal Quit } catch {}
        if (!$app.WaitForExit(1500)) { $app.Kill() }
    }
}
function GetImage {
    return Call capture @{target=@{kind='window';key=$w.key};maxPx=2048;permit=(Permit @('capture'))}
}
function Pixel($image,$x,$y) { return @{frame=$image.frame;x=[int]$x;y=[int]$y} }
function WaitReport($dir,$name,$timeout) {
    $clock=[Diagnostics.Stopwatch]::StartNew()
    $path=Join-Path $dir $name
    $watch=[IO.FileSystemWatcher]::new($dir,$name)
    try {
        while (!(Test-Path -LiteralPath $path)) {
            Check ($clock.ElapsedMilliseconds -lt $timeout) "No $name report"
            [void]$watch.WaitForChanged('All',200)
        }
        return [IO.File]::ReadAllText($path)
    } finally { $watch.Dispose() }
}
function Scenario {
    $hello=Call hello @{clientBuild='1';platform='win32'}
    Check ($hello.platform -eq 'win32' -and $hello.limits.nodes -eq 500) 'Hello mismatch'
    $probe=Call probe
    Write-Host ($probe|ConvertTo-Json -Compress)
    Check ($probe.lock -eq 'unlocked' -and $probe.local -and $probe.display -and $probe.stopReady) 'No unlocked desktop'
    if ($Scenario -eq 'win-helper') {
        $again=Call probe
        Check ($again.stopReady -and !$client.child.HasExited) 'Helper restarted'
        $tokens=$null
        $errors=$null
        $ast=[Management.Automation.Language.Parser]::ParseFile($helper,[ref]$tokens,[ref]$errors)
        $compile=$ast.FindAll({param($n) $n -is [Management.Automation.Language.CommandAst] -and $n.GetCommandName() -eq 'Add-Type'},$true)
        Check ($compile.Count -eq 1 -and $compile[0].Parent.Parent -is [Management.Automation.Language.NamedBlockAst]) 'Expected one top-level Add-Type'
        $blocked=[Client]::new($helper,$true)
        try {
            Check ($blocked.child.WaitForExit(5000) -and $blocked.child.ExitCode -ne 0) 'Execution policy not observed'
            Check ($blocked.child.StandardError.ReadToEnd() -match 'PSSecurityException|running scripts is disabled') 'No policy failure'
            Write-Host "pid=$($client.child.Id) two probes; top-level Add-Type=1; Restricted denied launch"
        } finally { $blocked.Dispose() }
        return
    }
    if ($Scenario -eq 'win-real-app') {
        Check (!(Get-Process notepad -ErrorAction SilentlyContinue)) 'Requires no existing Notepad'
        [IO.File]::WriteAllText((Join-Path $pwd 'sample.txt'),'This text enables Find.')
        $script:notepad=Start-Process "$env:SystemRoot\System32\notepad.exe" -ArgumentList 'sample.txt' -PassThru
        Check ($notepad.WaitForInputIdle(5000)) 'Notepad not idle'
        $notepad.Refresh()
        [Client]::OpenFind($notepad.MainWindowHandle)
    }
    Fixture $Scenario
    switch ($Scenario) {
        'win-policy' {
            . .\policy.ps1
            Test-NativePolicy
            $display=(Call list @{kind='displays'}).items[0]
            $request=@{target=@{kind='display';key=$display.key};maxPx=256;permit=(Permit @('capture'))}
            [void](Call capture $request ConsentRequired)
            $request.windows=@($w.key)
            $request.permit=Permit @('capture')
            [void](Call capture $request PolicyBlocked)
            Write-Host 'Unapproved visible window denied before sharing'
        }
        'win-tree' {
            $pair=@($list.items|Where-Object app -eq $w.app)
            Check ($pair.Count -eq 2 -and $pair[0].key -ne $pair[1].key -and ($pair.name -contains 'Observer')) 'HWND identity mismatch'
            $other=$pair | Where-Object name -eq 'Observer'
            $t=Call tree @{win=$other.key;maxNodes=50}
            Check ($t.nodes[0].role -eq 'Window' -and $t.nodes[0].name -eq 'Observer') 'Observer UIA mismatch'
            Check ($tree.nodes[0].role -eq 'Window' -and (Node Entry).role -eq 'Edit' -and (Node Count Button).role -eq 'Button') 'UIA roles mismatch'
            Check ($tree.truncated -and ($tree|ConvertTo-Json -Depth 8) -notmatch 'Private|never-export-this') 'Password exposed'
            $button=Node Count
            Signal Hide
            WaitLog '^changed$'
            [void](Call inspect @{intent=@{win=$w.key;gen=$tree.gen;ref=$button.ref;action='press';route='background';params=@{}}} 'StaleRef')
            Write-Host '2 distinct HWNDs, owned UIA roots, no password field, stale button refused'
        }
        'win-uipi' {
            # The UAC prompt is approved by the operator on the VM console, never by this client.
            $name='IntegrityReceiver'
            Check (!(Get-Process $name -ErrorAction SilentlyContinue)) 'A receiver is already running'
            $dir=Join-Path $pwd ([guid]::NewGuid().ToString('N'))
            [void][IO.Directory]::CreateDirectory($dir)
            $file=Join-Path $dir "$name.exe"
            try {
                Add-Type -Path .\receiver.cs -ReferencedAssemblies System.dll,System.Drawing.dll,System.Windows.Forms.dll -OutputAssembly $file -OutputType WindowsApplication
                Write-Host 'Waiting for operator approval of IntegrityReceiver.exe'
                $high=Start-Process -FilePath $file -Verb RunAs -PassThru
                try {
                    $info=(WaitReport $dir 'ready' 6000).Split(',')
                    $target=Get-Process -Id ([int]$info[0])
                    Check ($target.Id -eq $high.Id -and $target.ProcessName -eq $name -and [long]$info[2] -ne 0) 'Wrong receiver'
                    Check ([int]$info[1] -eq $client.child.SessionId) 'Not on the helper desktop'
                    Write-Host "elevated pid=$($target.Id) interactive session=$($info[1]) HWND=$($info[2]); limited helper pid=$($client.child.Id)"
                    $owner=(Call list @{kind='apps'}).items|Where-Object name -eq $name
                    Check ($owner.key -eq "win:${name}:denied") 'Receiver not marked as denied'
                    $windows=@((Call list @{kind='windows';app=$owner.key}).items)
                    Check ($windows.Count -eq 1) "Expected one receiver; found $($windows.Count)"
                    $key=$windows[0].key
                    $e=Call tree @{win=$key;maxNodes=100} PermissionDenied
                    Write-Host $e.reason
                    Check ($e.reason.Contains($name) -and $e.reason.Contains('higher integrity')) 'No UIPI explanation'
                    [void](Call capture @{target=@{kind='window';key=$key};maxPx=100;permit=(Permit @('capture'))} PermissionDenied)
                    # No references may be obtained from the elevated window. Even a live reference
                    # from the other window must fail with PermissionDenied, not StaleRef.
                    foreach ($action in 'press','set','type') {
                        $node=if ($action -eq 'press') { Node Count Button } else { Node Entry Edit }
                        $params=if ($action -eq 'press') { @{} } else { @{text='X'} }
                        $route=if ($action -eq 'type') {'foreground'} else {'background'}
                        $intent=@{action=$action;win=$key;gen=$tree.gen;ref=$node.ref;params=$params;route=$route}
                        $denied=Call inspect @{intent=$intent} PermissionDenied
                        Check ($denied.effect -eq 'none' -and $denied.reason -eq $e.reason) "Wrong refusal for $action"
                        Write-Host "$action refused before commit"
                    }
                } finally {
                    [IO.File]::WriteAllText((Join-Path $dir 'finish'),'finish')
                    $report=WaitReport $dir 'result' 4000
                    Write-Host $report
                }
                Check ($report -eq 'elevated=True automation=0 messages=0 keys=0 clicks=0 changes=0 value=initial total=0 live=True') 'Unexpected receiver effects or inactive counter'
            } finally {
                if ($high) { [void]$high.WaitForExit(5000) }
                Remove-Item -LiteralPath $dir -Recurse -Force
            }
        }
        'win-images' {
            $displays=(Call list @{kind='displays'}).items
            Write-Host ($displays | ConvertTo-Json -Compress)
            $image=GetImage
            $bytes=[Convert]::FromBase64String($image.png64)
            $width=$bytes[18]*256+$bytes[19]
            $height=$bytes[22]*256+$bytes[23]
            Check ($width -eq $w.bounds.w -and $height -eq $w.bounds.h) 'PNG bounds mismatch'
            Write-Host "Window PNG $width x $height"
            Check (@($displays.scale|Select-Object -Unique).Count -ge 2) 'Two differently scaled monitors required'
            throw 'No independently verified mixed-DPI screen and blank PrintWindow fixture'
        }
        'win-dpi' {
            $image=GetImage
            $pad=Node 'Drag area' Text
            $pt=Pixel $image ($pad.bounds.x-$w.bounds.x+10) ($pad.bounds.y-$w.bounds.y+10)
            $hit=Call locate @{win=$w.key;gen=$tree.gen;point=$pt}
            Check ($hit.ref -eq $pad.ref) 'Wrong hit'
            Signal Move
            WaitLog '^changed$'
            [void](Call locate @{win=$w.key;gen=$tree.gen;point=$pt} StaleFrame)
            Check (!((Events) -contains 'down')) 'Stale coordinates clicked'
            $displays=(Call list @{kind='displays'}).items
            Check (@($displays|Where-Object { $_.bounds.x -lt 0 }).Count -gt 0) 'No negative display origin or mixed DPI transition'
            throw 'No independently verified DPI and owner transition'
        }
        'win-click' {
            $entry=Node Entry Edit
            $type=Inspect type $entry @{text='X'} foreground
            Check ($type.focused -eq $true) 'Missing initial focus proof'
            Signal Blur
            WaitLog '^blurred$'
            [void](Commit $type @('front') FocusChanged)
            Check (!((Events) -contains 'keydown')) 'Key sent after focus moved'
            $tree=Tree
            $image=GetImage
            $button=Node Count Button
            $p=Pixel $image ($button.bounds.x-$w.bounds.x+15) ($button.bounds.y-$w.bounds.y+10)
            $plan=Inspect click $button @{point=$p} foreground
            Check ($plan.risk -contains 'consequence') 'Ambiguous click not marked consequential'
            [void](Commit $plan @('front') ConsentRequired)
            Check (!((Events) -contains 'invoke')) 'Click without approval'
            [void](Commit (Inspect click $button @{point=$p} foreground) @('front','consequence'))
            WaitLog '^invoke$'
            Check (@(Events|Where-Object { $_ -eq 'invoke' }).Count -eq 1) 'Wrong click count'
            Write-Host 'Focused entry changed: no key. One approved primary click delivered.'
        }
        'win-pointer' {
            $rows=Node Rows List
            [void](Commit (Inspect scroll $rows @{dx=0;dy=1} foreground) @('front'))
            $tree=Tree
            $image=GetImage
            $pad=Node 'Drag area' Text
            $from=Pixel $image ($pad.bounds.x-$w.bounds.x+10) ($pad.bounds.y-$w.bounds.y+10)
            $to=Pixel $image ($from.x+130) ($from.y+33)
            foreach ($bad in @((Pixel $image 80 12),(Pixel $image 1 140))) {
                [void](Call inspect @{intent=@{action='drag';win=$w.key;gen=$tree.gen;ref=$pad.ref;params=@{from=$bad;to=$to};route='foreground'}} StaleFrame)
            }
            $button=Node Count Button
            $other=Pixel $image ($button.bounds.x-$w.bounds.x+15) ($button.bounds.y-$w.bounds.y+10)
            [void](Call inspect @{intent=@{action='drag';win=$w.key;gen=$tree.gen;ref=$pad.ref;params=@{from=$from;to=$other};route='foreground'}} StaleFrame)
            $drag=Inspect drag $pad @{from=$from;to=$to} foreground
            Check ($drag.risk -contains 'consequence') 'Unclassified drag'
            [void](Commit $drag @('front') ConsentRequired)
            Check (!((Events) -contains 'down')) 'Button pressed on frame or before confirmation'
            [void](Commit (Inspect drag $pad @{from=$from;to=$to} foreground) @('front','consequence'))
            WaitLog '^up:140,43$'
            Check (@(Events|Where-Object { $_ -eq 'down' }).Count -eq 1) 'Incorrect button count'
            Write-Host ('events: '+((Events) -join ' '))
        }
        'win-stop' {
            foreach ($key in 16,1) {
                if ($key -eq 16) {
                    $plan=Inspect chord (Node Entry) @{keys=@('shift','left')} foreground
                } else {
                    $script:client=[Client]::new($helper,$false)
                    [void](Call hello @{clientBuild='1';platform='win32'})
                    Fixture win-stop
                    $image=GetImage
                    $pad=Node 'Drag area' Text
                    $from=Pixel $image ($pad.bounds.x-$w.bounds.x+10) ($pad.bounds.y-$w.bounds.y+10)
                    $to=Pixel $image ($from.x+200) ($from.y+50)
                    $plan=Inspect drag $pad @{from=$from;to=$to} foreground
                }
                $commit=@{ticket=$plan.ticket;permit=(Permit @('front','consequence'))}|ConvertTo-Json -Depth 6 -Compress
                $r=$client.StopDuring($commit,$key)|ConvertFrom-Json
                Write-Host ($r|ConvertTo-Json -Compress)
                Check ($r.data.stopped -and $r.data.released -and !$r.data.remainingKeys -and !$r.data.remainingButtons) 'Unconfirmed stop'
                CloseFixture
                $client.Dispose()
                $script:client=$null
            }
            throw 'Real release-failure injection requires a safe desktop transition'
        }
        'win-desktop' {
            . .\desktop.ps1
            Test-Desktop
        }
        'win-background' {
            $entry=Node Entry Edit
            $neutral=Inspect set $entry @{text='seed'}
            Check (!$neutral.risk -and $neutral.proof -eq 'unchanged') 'Unchanged value asked for overwrite'
            [void](Commit $neutral)
            foreach ($value in 'replacement','') {
                $overwrite=Inspect set $entry @{text=$value}
                Check ($overwrite.risk -contains 'consequence') 'Replacement omitted confirmation'
                [void](Commit $overwrite @() ConsentRequired)
            }
            $press=Inspect press (Node Count Button)
            Check ($press.risk -contains 'consequence') 'Unknown button effect must ask'
            [void](Commit $press @() ConsentRequired)
            [void](Commit (Inspect press (Node Count Button)) @('consequence'))
            [void](Commit (Inspect set $entry @{text='replacement'}) @('consequence'))
            [void](Commit (Inspect press (Node Ignore Button)) @('consequence') 'Unconfirmed')
            foreach ($event in 'invoke','value','ignored') { Check (@(Events | Where-Object {$_ -eq $event}).Count -eq 1) "Wrong $event count" }
            Check ([Client]::GetForegroundWindow() -eq $front) 'Observer lost foreground'
            Write-Host ('events: '+((Events) -join ' '))
        }
        'win-menu' {
            $tree=Call menus @{win=$w.key}
            Write-Host ($tree | ConvertTo-Json -Compress -Depth 4)
            $send=$tree.items|Where-Object { $_.path -contains 'Send' }
            $mark=$tree.items|Where-Object { $_.path -contains 'Mark' }
            $plan=Inspect menu $send @{path=@('Send')}
            Check ($plan.risk -contains 'consequence') 'Unclassified Send'
            [void](Commit $plan @() 'ConsentRequired')
            [void](Commit (Inspect menu $mark @{path=@('Mark')}))
            WaitLog '^menu$'
            $tree=Tree
            Check ((Node Marked MenuItem).role -eq 'MenuItem' -and @(Events|Where-Object {$_ -eq 'menu'}).Count -eq 1 -and !(Events|Where-Object {$_ -eq 'send'})) 'Menu receipt mismatch'
        }
        'win-foreground' {
            Check ((Events) -contains 'grant:True') 'Foreground grant was refused'
            [void](Commit (Inspect type (Node Entry) @{text='Z'} foreground) @('front'))
            $script:tree=Tree
            Check ((Node Entry).value -eq 'seedZ' -and $front -eq [Client]::GetForegroundWindow()) 'Insertion or restoration failed'
            CloseFixture
            [void](Call close)
            $client.Dispose()
            $script:client=[Client]::new($helper,$false)
            [void](Call hello @{clientBuild='1';platform='win32'})
            Fixture win-denied
            Check ((Events) -contains 'minimized') 'Target not minimized'
            [void](Commit (Inspect type (Node Entry) @{text='X'} foreground) @('front') 'ForegroundDenied')
            Check (!((Events) -contains 'keydown') -and !((Events) -contains 'value')) 'Input despite denial'
        }
        'win-real-app' {
            $owner=$apps.items|Where-Object name -eq notepad
            $windows=(Call list @{kind='windows';app=$owner.key}).items
            Write-Host "Notepad windows: $($windows.name)"
            $w=$windows|Where-Object name -eq 'Find'
            Check $w.key 'No Notepad Find window'
            $tree=Tree
            Write-Host (($tree.nodes|Select-Object role,name,actions,value|ConvertTo-Json -Depth 5 -Compress).Substring(0,400))
            $edit=$tree.nodes|Where-Object role -eq Edit
            Check ($edit.ref -and $edit.value -eq '') 'No empty Notepad Find field'
            foreach ($split in "`n","`t","`r",[char]0x85,[char]0x2028,[char]0x2029) {
                $line=Inspect set $edit @{text="one${split}two"}
                Check ($line.risk -contains 'consequence') "Missing control-character consent $([int][char]$split)"
                [void](Commit $line @() ConsentRequired)
            }
            $plain=Inspect set $edit @{text='Send message'}
            Check (!$plain.risk) 'Plain text in an empty field was classified as an overwrite or action'
            [void](Commit (Inspect set $edit @{text='Screen test'}))
            $tree=Tree
            Check (($tree.nodes|Where-Object role -eq Edit).value -eq 'Screen test' -and $front -eq [Client]::GetForegroundWindow()) 'Notepad value or focus mismatch'
            Write-Host 'Notepad Find: UIA Edit changed once, read back Screen test, no focus transitions'
        }
        default { throw 'NOT-VERIFIED: this desktop scenario needs additional hardware or an interactive operator' }
    }
}
$events=Join-Path $pwd events.txt
$helper=Join-Path $pwd helper.ps1
$exe=Join-Path $pwd Fixture.exe
$client=$app=$notepad=$null
try {
    Add-Type -Path .\client.cs -ReferencedAssemblies System.dll,System.Core.dll,System.Web.Extensions.dll,System.Windows.Forms.dll,System.Drawing.dll
    if (Test-Path $exe) { Remove-Item $exe }
    if ($Scenario -in 'win-background','win-menu') {
        $wpf=Join-Path ([Runtime.InteropServices.RuntimeEnvironment]::GetRuntimeDirectory()) WPF
        $refs=@('System.dll','System.Drawing.dll','System.Xaml.dll',"$wpf\PresentationCore.dll","$wpf\PresentationFramework.dll","$wpf\WindowsBase.dll","$wpf\UIAutomationTypes.dll")
        Add-Type -Path .\accessible.cs -ReferencedAssemblies $refs -OutputAssembly $exe -OutputType WindowsApplication
    } else {
        Add-Type -Path .\fixture.cs -ReferencedAssemblies System.dll,System.Drawing.dll,System.Windows.Forms.dll,Accessibility.dll -OutputAssembly $exe -OutputType WindowsApplication
    }
    $client=[Client]::new($helper,$false)
    Scenario
    if (!$client.child.HasExited) { Check ((Call close).released) 'Not released' }
    Write-Host "PASS $Scenario"
} catch {
    Write-Host "NOT-VERIFIED: $($_.Exception.Message) $($_.ScriptStackTrace)"
    if (Test-Path $events) { Write-Host ('events: '+((Events | Select-Object -First 15) -join ' ')) }
    exit 1
} finally {
    if ($client) { $client.Dispose() }
    CloseFixture
    if ($notepad -and !$notepad.HasExited) { $notepad.Kill() }
}
