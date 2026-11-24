@echo off
setlocal
cd /d "%~dp0"

set "PATH=%ProgramFiles%\nodejs;%LOCALAPPDATA%\Programs\nodejs;%USERPROFILE%\scoop\shims;%APPDATA%\npm;%LOCALAPPDATA%\Microsoft\WinGet\Links;%PATH%"

where node >nul 2>nul
if errorlevel 1 (
  echo [EchoFlow] Node.js nao encontrado no PATH.
  echo Instale o Node.js 20+ ^(LTS^) com:
  echo   winget install OpenJS.NodeJS.LTS
  echo ou baixe em https://nodejs.org/
  pause
  exit /b 1
)

node "%~dp0app\desktop.mjs" %*
set "EXIT_CODE=%ERRORLEVEL%"
if not "%EXIT_CODE%"=="0" (
  echo.
  echo [EchoFlow] O aplicativo encerrou com erro ^(codigo %EXIT_CODE%^).
  pause
  exit /b %EXIT_CODE%
)
