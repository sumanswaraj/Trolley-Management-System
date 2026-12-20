@echo off
cd /d "%~dp0"
if exist "node.exe" (
  ".\node.exe" offline.mjs
) else (
  node offline.mjs
)
if errorlevel 1 pause
