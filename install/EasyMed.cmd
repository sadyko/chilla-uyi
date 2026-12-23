@echo off
rem EasyMed Chilla launcher. Lives in the install root and is NEVER replaced by an
rem update (a running batch file must not change under cmd.exe), so keep it small.
rem   1. :boot  - the updater switches in a staged version / rolls back one that never started
rem               (no timer: a rollback may wait 5 x 60 s for the database)
rem   2. :run   - the server, from whatever `current` points at
rem   3. exit 75 = the server stopped for an update: :boot at once
rem   4. exit 4 = another EasyMed is running: say so and leave (no rollback, no loop)
rem      exit 6 = database missing or damaged: message, wait for a key (no rollback, no loop)
rem      exit 3 (port busy) and anything else: `crashed` lets the updater decide, then again after 10 s;
rem      `crashed` exit 75 = a confirmed version keeps crashing and a newer one was just staged: :boot at once
rem   5. the update tool exits with none of its own codes (0 4 6 7 75): node.exe could not load it
rem      (1 = ERR_MODULE_NOT_FOUND, a file of that version missing or damaged) or it crashed.
rem      :other runs the same command with the tool of another installed version. If none can,
rem      boot goes on as before; after `crashed` failed so 3 times in a row: :notool, no loop.
rem Exit codes: server\updater\exit-codes.js. node.exe trusts the Windows certificate store.
setlocal
chcp 65001 >nul
title EasyMed Chilla
cd /d "%~dp0"
set "EASYMED_ROOT=%~dp0"
set "EASYMED_DATA_DIR=%~dp0data"
set "NODE=%~dp0runtime\node.exe"
set "NOTOOL=0"
if not exist "%NODE%" (
  echo runtime\node.exe is missing. Run setup again.
  pause
  exit /b 1
)

:boot
call :findcli
if not defined CLI goto broken
"%NODE%" --use-system-ca "%CLI%" boot
set "RC=%ERRORLEVEL%"
call :other boot
if "%RC%"=="4" goto already
if "%RC%"=="6" goto nodata
if "%RC%"=="7" goto broken

:run
"%NODE%" --use-system-ca "current\server\index.js"
set "CODE=%ERRORLEVEL%"
if "%CODE%"=="75" goto boot
if "%CODE%"=="4" goto already
if "%CODE%"=="6" goto nodata
call :findcli
if not defined CLI goto broken
"%NODE%" --use-system-ca "%CLI%" crashed %CODE%
set "RC=%ERRORLEVEL%"
call :other crashed %CODE% || set /a NOTOOL+=1
if "%RC%"=="4" goto already
if "%RC%"=="6" goto nodata
if "%RC%"=="7" goto broken
if "%RC%"=="75" goto fixed
if %NOTOOL% GEQ 3 goto notool
echo.
echo EasyMed stopped (code %CODE%). Starting again in 10 seconds...
"%SystemRoot%\System32\timeout.exe" /t 10 /nobreak >nul
goto boot

:fixed
echo.
echo EasyMed stopped (code %CODE%) and keeps stopping. A newer version was downloaded and checked: switching to it now...
goto boot

:already
echo.
echo EasyMed is already running. Close this window.
"%SystemRoot%\System32\timeout.exe" /t 10 >nul
exit /b 4

:nodata
echo.
echo База данных недоступна или повреждена — программа не запущена. Копии сохранены в data\backups. Сообщите владельцу.
echo.
pause
exit /b 6

:broken
echo.
echo The installed version is missing: run setup again (it can fetch the missing version), or call the developer. EasyMed is not started.
echo.
pause
exit /b 7

:notool
echo.
echo Программа обновления EasyMed не запускается ни в одной установленной версии — EasyMed остановлен. Ошибка показана выше. Сообщите владельцу.
echo The EasyMed update tool fails in every installed version (code %RC%), so EasyMed is stopped. The error is shown above. Call the developer.
echo.
pause
exit /b 7

:findcli
rem update-cli.js of `current`; when `current` is missing, of the newest versions\* folder (as recover.cmd).
set "CLI=current\server\update-cli.js"
if exist "%CLI%" exit /b 0
rem Only a folder the updater finished staging (.staged-ok) counts. None at all: CLI is
rem cleared, and the caller stops with the "installed version is missing" message.
for /f "delims=" %%V in ('dir /b /ad /o-d versions 2^>nul') do if exist "versions\%%V\.staged-ok" if exist "versions\%%V\server\update-cli.js" (set "CLI=versions\%%V\server\update-cli.js" & goto :found)
set "CLI="
:found
exit /b 0

:other
rem CLI exited RC. One of its own codes: back at once, nothing else happens. Any other: run the
rem same command (%*) with the tool of another version, each in turn until one ends with one of
rem the codes; RC is then its code. It undoes or finishes from data\update-state.json what the
rem broken tool should have (a crashed version that never confirmed is rolled back). None
rem can: RC stays, exit /b 1.
for %%C in (0 4 6 7 75) do if "%RC%"=="%%C" (set "NOTOOL=0" & exit /b 0)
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
if defined DONE (
  echo The update tool of version %DONE% did it ^(code %RC%^).
  set "NOTOOL=0"
  exit /b 0
)
if defined TRIED echo No other installed version's update tool could run either.
set "RC=%FAILED%"
exit /b 1

:tryother
rem %1 = the version (X.Y.Z only), %2 %3 = the command. EASYMED_TOOL_FAILED tells that tool why it runs.
set "TRIED=1"
echo.
echo The update tool of this version failed (code %FAILED%). Trying the one of version %1 instead...
set "EASYMED_TOOL_FAILED=%FAILED%"
"%NODE%" --use-system-ca "versions\%1\server\update-cli.js" %2 %3
set "RC=%ERRORLEVEL%"
for %%C in (0 4 6 7 75) do if "%RC%"=="%%C" set "DONE=%1"
exit /b 0
