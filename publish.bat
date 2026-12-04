@echo off
title Create Infinity - Publish
set PSModulePath=
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\publish.ps1" %*
if errorlevel 1 (echo. & pause & exit /b 1)
timeout /t 5
