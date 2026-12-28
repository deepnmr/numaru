# Runs as the local user on the isolated test desktop. No network listener.
$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:LOCALAPPDATA ScreenLab
[void][IO.Directory]::CreateDirectory($dir)
Set-Location $dir
$port = New-Object IO.Ports.SerialPort 'COM1',115200
$port.ReadBufferSize = 65536
$port.Open()
try {
  $buf = New-Object Text.StringBuilder
  while ($true) {
    $line = $port.ReadLine().Trim()
    try {
      if ($line -eq 'ready') {
        [void]$buf.Clear()
        $port.WriteLine("ready $([Environment]::OSVersion.Version) session=$((Get-Process -Id $PID).SessionId) policy=$(Get-ExecutionPolicy)")
      } elseif ($line.StartsWith('+')) {
        if ($buf.Length -gt 1000000) { throw 'Bundle too large' }
        [void]$buf.Append($line.Substring(1))
        $port.WriteLine("+$($buf.Length)")
      } elseif ($line -match '^run (win-[a-z-]+)$') {
        $case = $Matches[1]
        $json = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($buf.ToString())) | ConvertFrom-Json
        foreach ($f in $json.PSObject.Properties) {
          if ($f.Name -notmatch '^[a-z-]+\.(ps1|cs|json)$') { throw 'Bad test file name' }
          $path = Join-Path $dir $f.Name
          [IO.File]::WriteAllText($path,$f.Value,[Text.Encoding]::UTF8)
          if ($path.EndsWith('.ps1')) {
            $parseErrors = $null
            [void][Management.Automation.Language.Parser]::ParseFile($path,[ref]$null,[ref]$parseErrors)
            if ($parseErrors) { throw ($parseErrors | Out-String) }
            $port.WriteLine("Parsed $($f.Name)")
          }
        }
        $port.WriteLine("Running $case")
        & powershell.exe -NoProfile -NonInteractive -File .\scenario.ps1 $case 2>&1 | ForEach-Object { $port.WriteLine("out $_") }
        $port.WriteLine("exit $LASTEXITCODE")
      } elseif ($line -eq 'shutdown') {
        $port.WriteLine('shutdown')
        shutdown.exe /s /t 0
        break
      }
    } catch {
      $port.WriteLine("error $($_.Exception.Message) $($_.ScriptStackTrace)")
      $port.WriteLine('exit 1')
    }
  }
} finally { $port.Dispose() }
