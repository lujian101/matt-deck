@echo off
setlocal
cd /d "%~dp0"

set "PORT=%MATT_DECK_PORT%"
if "%PORT%"=="" set "PORT=4317"
set "URL=http://127.0.0.1:%PORT%"

where node >nul 2>&1
if errorlevel 1 (
  echo [matt-deck] Node.js ^>= 22 is required.
  exit /b 1
)

if not exist "node_modules\markdown-it\package.json" (
  echo [matt-deck] Dependencies missing. Run "npm install" first.
  exit /b 1
)

node "scripts\launch.mjs"
if errorlevel 1 (
  echo [matt-deck] Failed to start server on %URL%.
  exit /b %ERRORLEVEL%
)

if /i "%1"=="--no-open" exit /b 0
if "%MATT_DECK_NO_OPEN%"=="1" exit /b 0

start "" "%URL%"
exit /b 0
