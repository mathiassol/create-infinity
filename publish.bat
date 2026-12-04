@echo off
title Create Infinity - Publish
set PSModulePath=
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\publish.ps1" %*
echo.
pause
