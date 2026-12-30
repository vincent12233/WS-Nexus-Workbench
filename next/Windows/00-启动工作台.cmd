@echo off
setlocal EnableExtensions DisableDelayedExpansion
chcp 65001 >nul
if not exist "%~dp0Nexus.Windows.exe" goto missing
if not exist "%~dp0Nexus.files.sha256" goto missing
start "" /d "%~dp0." "%~dp0Nexus.Windows.exe" --acceptance
exit /b %errorlevel%
:missing
echo 请先完整解压独立验收包，再从解压后的目录打开工作台。
pause
exit /b 2
