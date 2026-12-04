@echo off
title Create Infinity - Git setup
set PSModulePath=
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\setup-git.ps1" %*
echo.
pause
