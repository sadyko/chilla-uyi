@echo off
rem PUBLISH_CMD_V1 - publish a new EasyMed Chilla version to the clinic.
rem Double-click it. It asks for the version number and runs scripts\release.mjs,
rem which checks everything and asks "Publish to the clinic? (y/N)" before it
rem changes anything. See docs\RELEASING.md, section 1.
chcp 65001 >nul
cd /d "%~dp0"
set "V="
set /p "V=New version number, for example 1.0.1 (empty = cancel): "
if "%V%"=="" goto :end
node scripts\release.mjs "%V%"
:end
echo.
pause
