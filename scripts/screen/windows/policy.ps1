# Compile the same C# definitions as the product, without entering its stdin loop.
# This test has no product entry point or way to inject anything into the helper.
function Test-NativePolicy {
    $refs=@('System.dll','System.Core.dll','System.Web.Extensions.dll','System.Drawing.dll')
    $wpf=Join-Path ([Runtime.InteropServices.RuntimeEnvironment]::GetRuntimeDirectory()) WPF
    foreach ($lib in 'UIAutomationClient','UIAutomationTypes','WindowsBase') {
        $file=Join-Path $wpf "$lib.dll"
        [void][Reflection.Assembly]::LoadFrom($file)
        $refs+=$file
    }
    $tokens=$errors=$null
    $ast=[Management.Automation.Language.Parser]::ParseFile($helper,[ref]$tokens,[ref]$errors)
    $source=$ast.FindAll({param($n) $n -is [Management.Automation.Language.StringConstantExpressionAst] -and $n.Value.Contains('public static class DesktopChannel')},$true)
    Check (!$errors -and $source.Count -eq 1) 'Expected one C# helper'
    Add-Type -TypeDefinition $source[0].Value -ReferencedAssemblies $refs
    $flags=[Reflection.BindingFlags]'Static,NonPublic'
    $unsafe=[DesktopChannel].GetMethod('UnsafeApp',$flags)
    foreach ($name in 'mintty','alacritty','wezterm-gui','PuTTY.exe','Code - Insiders','Cursor','idea64.exe','KeePass','Bitwarden','Windows.ImmersiveControlPanel_cw5n1h2txyewy!App') {
        Check ($unsafe.Invoke($null,@($name))) "Missing application exclusion: $name"
    }
    foreach ($name in 'notepad.exe','Calculator.exe','Paint','Cursorial') {
        Check (!$unsafe.Invoke($null,@($name))) "Ordinary app excluded: $name"
    }
    $key=[DesktopChannel].GetMethod('AppKey',$flags)
    $one=$key.Invoke($null,@([string]$exe,'Family!First'))
    $two=$key.Invoke($null,@([string]$exe,'Family!Second'))
    Check ($one -ne $two) 'Different hosted package identities shared an app key'
    $content=[DesktopChannel].GetMethod('ContentWindow',$flags)
    $denied=$false
    try { [void]$content.Invoke($null,@($front,$true,0)) } catch { $denied=$_.Exception.GetBaseException().Message -eq 'PolicyBlocked' }
    Check $denied 'Unresolved frame host accepted'
    Write-Host 'Image exclusions, normal app controls, package key separation and missing hosted child verified'

    $risk=[DesktopChannel].GetMethod('Consequential',$flags)
    foreach ($action in 'press','toggle','click','menu','drag') {
        foreach ($label in 'OK','Yes','Confirm','Install','Allow','Run','Order','Checkout','Reset','Format','Send','',([char]0x26a0).ToString(),'Payer') {
            Check ($risk.Invoke($null,@($action,'Button',$label,[string[]]@()))) "Missing consent: $action $label"
        }
    }
    Check (!$risk.Invoke($null,@('click','Button','Mark',[string[]]@()))) 'Safe Mark click required consequence'
    $same=[DesktopChannel].GetMethod('SameScene',$flags)
    $initial=[string[]]@('A:1:position:96','B:2:position:96')
    [void]$same.Invoke($null,@($initial,$initial))
    foreach ($modified in 'B:2:position:96,A:1:position:96','A:1:position:96','A:1:position:96,B:2:moved:96','A:1:position:96,C:3:position:96') {
        $denied=$false
        try { [void]$same.Invoke($null,@($initial,[string[]]$modified.Split(','))) } catch { $denied=$_.Exception.GetBaseException().Message -eq 'StaleFrame' }
        Check $denied 'Changed display order, count, bounds or identity allowed'
    }
    Write-Host 'Control confirmation matrix and scene comparison verified'
    # Window 3 was brought forward from under 1 and 2; 9 is new since then.
    $covered=[DesktopChannel].GetMethod('Covered',$flags)
    Check ($null -ne $covered) 'The window order is not kept'
    $before=[Collections.Generic.List[IntPtr]][IntPtr[]]@(1,2,3,4,5)
    foreach ($case in @(
        @('1,3,2,4,5',2),@('3,1,2,4,5',2),@('1,3,9,2,4,5',2),
        @('1,2,3,4,5',0),@('1,3,4,2,5',0),@('1,2,4,5',0),@('1,3',0)
    )) {
        $now=[Collections.Generic.List[IntPtr]][IntPtr[]]@($case[0].Split(',') | ForEach-Object { [int]$_ })
        Check ($covered.Invoke($null,@($before,$now,[IntPtr]3)).ToInt64() -eq $case[1]) "Wrong place for the window in $($case[0])"
    }
    Write-Host 'The place of a returned window under those that covered it verified'
    $fitted=[DesktopChannel].GetMethod('Fitted',$flags)
    Check ($null -ne $fitted) 'A large picture is not made smaller'
    $noise=[Drawing.Bitmap]::new(200,150)
    try {
        $random=[Random]::new(1)
        for ($y=0;$y -lt 150;$y++) { for ($x=0;$x -lt 200;$x++) {
            $noise.SetPixel($x,$y,[Drawing.Color]::FromArgb($random.Next(256),$random.Next(256),$random.Next(256)))
        } }
        $whole=[Drawing.Rectangle]::new(0,0,200,150)
        $call=[object[]]@($noise,$whole,[double]1,4194304,$null)
        [void]$fitted.Invoke($null,$call)
        Check ($call[4].Width -eq 200 -and $call[4].Height -eq 150) 'A picture that fits was changed'
        $call=[object[]]@($noise,$whole,[double]1,20000,$null)
        $bytes=[byte[]]$fitted.Invoke($null,$call)
        $stream=[IO.MemoryStream]::new($bytes)
        $sent=[Drawing.Image]::FromStream($stream)
        Check ($bytes.Length -le 20000 -and $call[4].Width -lt 200 -and $sent.Size -eq $call[4]) 'A large picture does not fit, or its size is wrong'
        $sent.Dispose()
    } finally { $noise.Dispose() }
    Write-Host 'A picture over the limit is sent smaller, with its own size'
    $pointer=[DesktopChannel].GetMethod('CheckPointer',$flags)
    $cursor=[Windows.Forms.Cursor]::Position
    $wrong=[Drawing.Point]::new(($cursor.X+1),$cursor.Y)
    $denied=$false
    try { [void]$pointer.Invoke($null,@($front,$wrong)) } catch { $denied=$_.Exception.GetBaseException().Message -eq 'StaleFrame' }
    Check $denied 'Moved pointer would be pressed'
    $denied=$false
    try { [void]$pointer.Invoke($null,@([IntPtr]::Zero,$cursor)) } catch { $denied=$_.Exception.GetBaseException().Message -eq 'StaleFrame' }
    Check $denied 'Wrong root window accepted'
    Write-Host 'Mouse-down mismatch refused for both cursor and root'
}
