@echo off
title Illumination - rebuild and start (keep this window open)
cd /d "%~dp0"
echo Stopping the old server on port 3000, if one is running...
for /f "tokens=5" %%p in ('netstat -ano ^| findstr ":3000 " ^| findstr LISTENING') do taskkill /PID %%p /F
echo Building...
npm run prod
pause
