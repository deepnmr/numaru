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
