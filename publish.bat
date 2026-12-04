@echo off
title Create Infinity - Publish
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\publish.ps1" %*
echo.
pause
