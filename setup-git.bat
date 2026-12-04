@echo off
title Create Infinity - Git setup
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\setup-git.ps1" %*
echo.
pause
