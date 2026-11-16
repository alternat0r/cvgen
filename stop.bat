@echo off
rem Stops the CV Gen server started by start.bat, plus any Chrome it launched for PDFs.
rem Other Node programs and your normal Chrome windows are not affected.
setlocal
cd /d "%~dp0"
set "SELF=%~f0"

powershell -NoProfile -ExecutionPolicy Bypass -Command "$s = Get-Content -Raw -LiteralPath $env:SELF; Invoke-Expression $s.Substring($s.LastIndexOf('::PS::') + 6)"
if errorlevel 1 (
  pause
  exit /b 1
)
timeout /t 3 >nul 2>nul
exit /b 0

::PS::
$script = Join-Path (Get-Location).Path 'server\index.js'
$find = {
  Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
    Where-Object { $_.CommandLine -and $_.CommandLine.Contains($script) }
}

$running = @(& $find)
if (-not $running) {
  Write-Host 'CV Gen is not running.'
  exit 0
}

foreach ($process in $running) {
  & taskkill /PID $process.ProcessId /T /F | Out-Null
}

Start-Sleep -Milliseconds 500
if (& $find) {
  Write-Host 'CV Gen could not be stopped. Try running stop.bat as administrator.'
  exit 1
}
Write-Host 'CV Gen stopped.'
exit 0
