@echo off
title Illumination - server (keep this window open)
cd /d "%~dp0"
npm run start --prefix apps/suite
pause
