@echo off
rem The one way to run the live app. See tools\suite\suite.ps1 for what each word does.
rem   suite status ^| start ^| stop ^| restart ^| rebuild ^| rollback ^| setup
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\suite\suite.ps1" %*
if "%~1"=="" pause
