@echo off
rem Starts CV Gen in the background. Logs go to data\server.log and data\server.err.log.
rem Optional: set PORT first to use a port other than 3000.
setlocal
cd /d "%~dp0"
if not defined PORT set "PORT=3000"
set "SELF=%~f0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Install Node 20 or later from https://nodejs.org
  pause
  exit /b 1
)

if not exist "node_modules\" (
  echo Installing dependencies. The first run can take a few minutes...
  call npm install --no-fund --no-audit
  if errorlevel 1 (
    echo Installing dependencies failed.
    pause
    exit /b 1
  )
)

powershell -NoProfile -ExecutionPolicy Bypass -Command "$s = Get-Content -Raw -LiteralPath $env:SELF; Invoke-Expression $s.Substring($s.LastIndexOf('::PS::') + 6)"
if errorlevel 1 (
  pause
  exit /b 1
)
timeout /t 3 >nul 2>nul
exit /b 0

::PS::
$script = Join-Path (Get-Location).Path 'server\index.js'
$port = [int]$env:PORT
$url = "http://localhost:$port"

$running = Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -and $_.CommandLine.Contains($script) }
if ($running) {
  Write-Host "CV Gen is already running (PID $($running.ProcessId -join ', '))."
  exit 0
}

if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) {
  Write-Host "Port $port is already used by another program. Close it, or run: set PORT=3001 and start again."
  exit 1
}

New-Item -ItemType Directory -Force -Path 'data' | Out-Null
$process = Start-Process -FilePath 'node' -ArgumentList ('"' + $script + '"') -WindowStyle Hidden -PassThru `
  -RedirectStandardOutput 'data\server.log' -RedirectStandardError 'data\server.err.log'

for ($i = 0; $i -lt 60; $i++) {
  if ($process.HasExited) { break }
  $client = New-Object System.Net.Sockets.TcpClient
  try {
    $client.Connect('127.0.0.1', $port)
    Write-Host "CV Gen is running at $url (PID $($process.Id))."
    Write-Host 'Run stop.bat to stop it.'
    exit 0
  } catch {
    Start-Sleep -Milliseconds 250
  } finally {
    $client.Close()
  }
}

Write-Host 'CV Gen did not start. Details from data\server.err.log:'
Get-Content 'data\server.err.log' -Tail 20 -ErrorAction SilentlyContinue | Write-Host
if (-not $process.HasExited) { & taskkill /PID $process.Id /T /F | Out-Null }
exit 1
