@echo off
rem EasyMed Chilla - one-time setup. Double-click this file.
rem Downloads Node.js (pinned version, checked by SHA256 and --version) into %TEMP%, then
rem hands over to setup.mjs, which checks the install folder before anything is written
rem into it and only then puts node.exe into <install>\runtime. This file writes nothing
rem into the install folder, and reuses its runtime\node.exe only in a folder setup made
rem (.chilla-root). No PowerShell needed for any of this.
rem curl, tar and certutil are Windows' own (System32), never whatever PATH finds first:
rem Git's GNU tar cannot read the zip and takes "C:" for a remote host.
rem Behind a proxy: in a cmd window, set HTTPS_PROXY=http://<proxy>:<port>, then start
rem setup.cmd from that window (README.txt). curl reads it; Node needs NODE_USE_ENV_PROXY=1.
setlocal EnableExtensions
title EasyMed Chilla - setup
cd /d "%~dp0"

rem Node.js for the clinic PC. To move to a newer Node 24, change both lines:
rem the SHA256 is the node-v<version>-win-x64.zip line of
rem https://nodejs.org/dist/v<version>/SHASUMS256.txt
set "NODE_VER=24.24.0"
set "NODE_SHA=97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc"
set "SYS32=%SystemRoot%\System32"
set "ZIP="
set "UNZ="

echo.
echo  EasyMed Chilla - one-time setup
echo  ===============================
echo.
ver | "%SYS32%\findstr.exe" /c:"Version 10." >nul
if errorlevel 1 (
  echo This needs Windows 10 or 11.
  goto fail
)
if /i not "%PROCESSOR_ARCHITECTURE%"=="AMD64" (
  echo This needs 64-bit Windows.
  goto fail
)
if not exist "%SYS32%\curl.exe" ( echo curl.exe is missing - Windows 10 version 1803 or newer is needed. & goto fail )
if not exist "%SYS32%\tar.exe" ( echo tar.exe is missing - Windows 10 version 1803 or newer is needed. & goto fail )
if defined HTTPS_PROXY set "NODE_USE_ENV_PROXY=1"

set "ROOT=C:\EasyMed-Chilla"
set /p "ROOT=Install folder [C:\EasyMed-Chilla]: "
set "ROOT=%ROOT:"=%"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"
rem A folder below a drive, like C:\EasyMed-Chilla: never a drive root or a relative path.
if not "%ROOT:~1,2%"==":\" goto badroot
if "%ROOT:~3%"=="" goto badroot
rem Folder names of Latin letters A-Z, digits, space and . _ - ( ) only, checked before anything
rem else uses the name: EasyMed.cmd breaks on an ampersand, caret, percent or exclamation mark,
rem and the Startup starter (UTF-8) is read by cmd.exe in the OEM code page. setup.mjs checks
rem the same and more (no "." or ".." names, none ending in a space or a dot).
set "BADCH="
setlocal EnableDelayedExpansion
rem A "#" in front keeps X and D defined when everything is stripped from them.
set "X=#!ROOT:~3!"
set "D=#!ROOT:~0,1!"
for %%C in (A B C D E F G H I J K L M N O P Q R S T U V W X Y Z) do (
  set "X=!X:%%C=!"
  set "D=!D:%%C=!"
)
for %%C in (0 1 2 3 4 5 6 7 8 9) do set "X=!X:%%C=!"
set "X=!X: =!"
set "X=!X:.=!"
set "X=!X:_=!"
set "X=!X:-=!"
set "X=!X:(=!"
set "X=!X:)=!"
set "X=!X:\=!"
if not "!X!!D!"=="##" set "BADCH=1"
endlocal & set "BADCH=%BADCH%"
if defined BADCH goto badchars

rem Never an EasyMed program folder or a folder inside one (the old EasyMed's folder holds
rem server\index.js). setup.mjs checks this and more again before it writes anything.
set "UP=%ROOT%"
:upcheck
if exist "%UP%\server\index.js" goto inprogram
for %%P in ("%UP%\..") do set "NEXT=%%~fP"
if /i "%NEXT%"=="%UP%" goto upok
set "UP=%NEXT%"
goto upcheck
:upok

rem An existing install folder is used only when setup made it (it holds .chilla-root) or it is
rem empty. Only then is its runtime\node.exe trusted (and still checked with --version).
set "MARKED="
if exist "%ROOT%\.chilla-root" set "MARKED=1"
if defined MARKED goto rootok
if not exist "%ROOT%\" goto rootok
set "ANY="
for /f "usebackq delims=" %%F in (`dir /b /a "%ROOT%" 2^>nul`) do set "ANY=1"
if defined ANY goto notours
:rootok

set "NODE="
set "NODEARGS="
if not defined MARKED goto getnode
if not exist "%ROOT%\runtime\node.exe" goto getnode
set "HAVE="
for /f "usebackq delims=" %%V in (`call "%ROOT%\runtime\node.exe" --version 2^>nul`) do if not defined HAVE set "HAVE=%%V"
if "%HAVE%"=="v%NODE_VER%" (
  set "NODE=%ROOT%\runtime\node.exe"
  goto havenode
)
echo runtime\node.exe reports "%HAVE%", not v%NODE_VER%: setup replaces it.

:getnode
echo.
echo Downloading Node.js %NODE_VER% ...
set "ZIP=%TEMP%\chilla-node-v%NODE_VER%-%RANDOM%%RANDOM%.zip"
"%SYS32%\curl.exe" -fL --retry 3 -o "%ZIP%" "https://nodejs.org/dist/v%NODE_VER%/node-v%NODE_VER%-win-x64.zip"
if errorlevel 1 ( echo Download failed - check the internet connection. & goto fail )
set "GOT="
for /f "skip=1 delims=" %%H in ('%SYS32%\certutil.exe -hashfile "%ZIP%" SHA256') do if not defined GOT set "GOT=%%H"
set "GOT=%GOT: =%"
if /i not "%GOT%"=="%NODE_SHA%" ( echo The Node.js download is not the expected file - stopped. & goto fail )
set "UNZ=%TEMP%\chilla-node-%RANDOM%%RANDOM%"
if exist "%UNZ%" ( echo "%UNZ%" already exists - run setup again. & set "UNZ=" & goto fail )
mkdir "%UNZ%"
if errorlevel 1 ( echo Could not make the folder "%UNZ%". & set "UNZ=" & goto fail )
if not exist "%UNZ%\" ( echo Could not make the folder "%UNZ%". & set "UNZ=" & goto fail )
"%SYS32%\tar.exe" -xf "%ZIP%" -C "%UNZ%"
if errorlevel 1 ( echo Could not unpack Node.js. & goto fail )
set "NODE=%UNZ%\node-v%NODE_VER%-win-x64\node.exe"
if not exist "%NODE%" ( echo node.exe is not in the Node.js download. & goto fail )
set "GOTV="
for /f "usebackq delims=" %%V in (`call "%NODE%" --version 2^>nul`) do if not defined GOTV set "GOTV=%%V"
if not "%GOTV%"=="v%NODE_VER%" ( echo The downloaded node.exe reports "%GOTV%", not v%NODE_VER% - stopped. & goto fail )
set NODEARGS=--node-from "%NODE%" --node-version v%NODE_VER%

:havenode
echo Node.js: OK
rem --use-system-ca: the Windows certificate store (antivirus or company roots) for GitHub and Telegram.
"%NODE%" --use-system-ca "%~dp0setup.mjs" "%ROOT%" %NODEARGS%
set "RC=%errorlevel%"
call :cleanup
if not "%RC%"=="0" goto failed
echo.
pause
exit /b 0

:badroot
echo "%ROOT%" cannot be the install folder: give a folder like C:\EasyMed-Chilla.
goto fail

:badchars
echo The install folder may use only Latin letters (A-Z), digits, spaces and . _ - ( ) in its name.
echo Give a folder like C:\EasyMed-Chilla.
goto fail

:notours
echo "%ROOT%" exists and was not made by setup: choose a new or empty folder.
goto fail

:inprogram
echo "%ROOT%" is an EasyMed program folder or inside one ("%UP%" holds server\index.js).
echo Give a new folder, like C:\EasyMed-Chilla.
goto fail

:cleanup
if defined UNZ if exist "%UNZ%\" rmdir /s /q "%UNZ%"
if defined ZIP if exist "%ZIP%" del /q "%ZIP%"
exit /b 0

:fail
call :cleanup
:failed
echo.
echo Setup did not finish.
pause
exit /b 1
