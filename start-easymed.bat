@echo off
title EasyMed Light
cd /d "%~dp0"
echo Starting EasyMed Light on http://localhost:9000 ...
node server\index.js
echo.
echo Server stopped. Press any key to close.
pause >nul
