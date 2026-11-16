@echo off
rem Deploys CV Gen to cvgen.ly.my by running deploy\deploy.sh with Git Bash.
rem Use "deploy.bat --setup" the first time, or to prepare a new server.
rem Optional: set DEPLOY_SERVER first to use an SSH host other than ly-server.
setlocal
cd /d "%~dp0"

rem Git's own bash is needed. A "bash" on the PATH may be WSL's, which can't see the SSH config.
set "GITBASH="
for %%P in ("%ProgramFiles%\Git\bin\bash.exe" "%ProgramFiles(x86)%\Git\bin\bash.exe" "%LocalAppData%\Programs\Git\bin\bash.exe") do (
  if not defined GITBASH if exist %%P set "GITBASH=%%~P"
)
if not defined GITBASH (
  for /f "delims=" %%G in ('where git 2^>nul') do (
    if not defined GITBASH if exist "%%~dpG..\bin\bash.exe" set "GITBASH=%%~dpG..\bin\bash.exe"
  )
)
if not defined GITBASH (
  echo Git for Windows was not found. Install it from https://git-scm.com and try again.
  pause
  exit /b 1
)

if defined DEPLOY_SERVER (echo Deploying to %DEPLOY_SERVER%...) else (echo Deploying to ly-server...)

"%GITBASH%" deploy/deploy.sh %*
if errorlevel 1 (
  echo.
  echo Deploy failed. See the messages above. If the new version didn't start, the previous one was put back.
  pause
  exit /b 1
)

echo.
echo Deployed. Cloudflare may still serve old JS and CSS for a few hours; purge its cache if the change must reach everyone now.
pause
exit /b 0
