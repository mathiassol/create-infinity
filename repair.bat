@echo off
title Create Infinity - Repair
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\update.ps1" -Force %*
echo.
pause
