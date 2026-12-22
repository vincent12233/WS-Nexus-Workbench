@echo off
setlocal EnableExtensions DisableDelayedExpansion
title WS Nexus - WAHA GOWS 2026.11.1
cd /d "%SystemRoot%\System32" || exit /b 1
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -STA -ExecutionPolicy RemoteSigned -File "%~dp0Start-WAHA.ps1"
if errorlevel 1 goto failed
exit /b 0
:failed
echo WAHA startup not confirmed. Review the message above.
pause
exit /b 1
