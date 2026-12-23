@echo off
rem Manual way back: point `current` at the previous version in versions\.
rem The clinic database is kept as it is, except when the last update was never confirmed
rem and its version had started: then the copy from before that update is put back.
rem If the update tool of `current` cannot run (none of its codes: e.g. 1 = ERR_MODULE_NOT_FOUND),
rem :other runs `recover` with the tool of another installed version (as EasyMed.cmd does).
setlocal
chcp 65001 >nul
title EasyMed Chilla - back to the previous version
cd /d "%~dp0"
set "EASYMED_ROOT=%~dp0"
set "EASYMED_DATA_DIR=%~dp0data"
set "NODE=%~dp0runtime\node.exe"
echo.
echo This switches EasyMed back to the previous version.
echo The clinic database is kept as it is.
echo.
echo Close the EasyMed window first, then press any key.
pause >nul
call :findcli
if not defined CLI (
  echo No installed EasyMed version was found in versions\. Run setup again.
  pause
  exit /b 7
)
"%~dp0runtime\node.exe" --use-system-ca "%CLI%" recover
set "RC=%ERRORLEVEL%"
call :other recover
if "%RC%"=="4" (
  echo.
  echo EasyMed is still running. Close its window, then run recover.cmd again.
  pause
  exit /b 4
)
rem 6 = the database is missing or damaged, 7 = no version can be linked, 8 = it did not go
rem back (it must wait, or failed): update-cli.js printed why. EasyMed must not just be
rem started again, so no "Start EasyMed again" here.
if "%RC%"=="6" goto notdone
if "%RC%"=="7" goto notdone
if "%RC%"=="8" goto notdone
rem Any other code (node.exe crashed, 9009 = node.exe missing): it did not finish either.
if not "%RC%"=="0" goto failed
echo.
echo Start EasyMed again: double-click EasyMed.cmd, or restart the PC.
pause
exit /b 0

:failed
echo.
echo recover.cmd did not finish (code %RC%). See data\update.log.
:notdone
echo.
pause
exit /b %RC%

:findcli
rem update-cli.js of `current`; when `current` is missing, of the newest versions\* folder.
set "CLI=current\server\update-cli.js"
if exist "%CLI%" exit /b 0
rem Only a folder the updater finished staging (.staged-ok) counts. None at all: CLI is
rem cleared, and the caller stops with the "installed version is missing" message.
for /f "delims=" %%V in ('dir /b /ad /o-d versions 2^>nul') do if exist "versions\%%V\.staged-ok" if exist "versions\%%V\server\update-cli.js" (set "CLI=versions\%%V\server\update-cli.js" & goto :found)
set "CLI="
:found
exit /b 0

:other
rem As EasyMed.cmd's :other, with recover's codes (0 4 6 7 8). CLI exited RC. One of them: back
rem at once. Any other: `recover` with the tool of another version, each in turn until one ends
rem with one of them; RC is then its code. None can: RC stays, and :failed says so.
for %%C in (0 4 6 7 8) do if "%RC%"=="%%C" exit /b 0
set "FAILED=%RC%"
set "DONE="
set "TRIED="
rem The versions, from node.exe alone (it loads no file of any version, so it works however
rem broken they are): plain X.Y.Z folders with .staged-ok and server\update-cli.js, except the
rem one whose tool just failed (CLI's real folder); the version the pending switch came from
rem first (it ran here before, and made that switch), then the others, newest first.
set "PICK=const f=require('fs'),p=require('path'),n=(v)=>v.split('.').map(Number);let cur='',from='',vs=[];"
set "PICK=%PICK%try{cur=p.basename(p.resolve(f.realpathSync(process.argv[1]),'..','..'))}catch{}"
set "PICK=%PICK%try{from=String(JSON.parse(f.readFileSync('data/update-state.json','utf8')).pending.from)}catch{}"
set "PICK=%PICK%try{vs=f.readdirSync('versions')}catch{}"
set "PICK=%PICK%vs=vs.filter((v)=>/^\d+\.\d+\.\d+$/.test(v)&&v!==cur&&f.existsSync('versions/'+v+'/.staged-ok')&&f.existsSync('versions/'+v+'/server/update-cli.js'));"
set "PICK=%PICK%vs.sort((a,b)=>{const x=n(a),y=n(b);return (b===from)-(a===from)||y[0]-x[0]||y[1]-x[1]||y[2]-x[2]});console.log(vs.join('\n'))"
for /f "delims=" %%V in ('2^>nul "%NODE%" -e "%PICK%" "%CLI%"') do if not defined DONE call :tryother %%V %*
set "PICK="
set "EASYMED_TOOL_FAILED="
if defined DONE exit /b 0
if defined TRIED echo No other installed version's update tool could run either.
set "RC=%FAILED%"
exit /b 1

:tryother
rem %1 = the version (X.Y.Z only), %2 = the command. EASYMED_TOOL_FAILED tells that tool why it runs.
set "TRIED=1"
echo.
echo The update tool of this version failed (code %FAILED%). Trying the one of version %1 instead...
set "EASYMED_TOOL_FAILED=%FAILED%"
"%NODE%" --use-system-ca "versions\%1\server\update-cli.js" %2
set "RC=%ERRORLEVEL%"
for %%C in (0 4 6 7 8) do if "%RC%"=="%%C" set "DONE=%1"
exit /b 0
