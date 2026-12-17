@echo off
rem ASCII only: cmd misreads Korean text in .bat files. Korean messages are printed by server.mjs.
cd /d "%~dp0"
title preCheck
rem Use the bundled node.exe if this folder has one (distribution zip), otherwise the installed Node.js
set "NODE=node"
if exist "%~dp0node.exe" set "NODE=%~dp0node.exe"
if "%NODE%"=="node" (
  where node >nul 2>nul
  if errorlevel 1 (
    echo [ERROR] Node.js is not installed. Install it from https://nodejs.org and run again.
    pause
    exit /b 1
  )
)
rem node_modules is not shipped: install it once from preCheckTalk\package-lock.json (needs npm = installed Node.js)
if not exist "%~dp0preCheckTalk\node_modules\@anthropic-ai\sdk\package.json" (
  where npm >nul 2>nul
  if errorlevel 1 (
    echo [ERROR] npm is not installed. Install Node.js from https://nodejs.org and run again.
    pause
    exit /b 1
  )
  echo Installing packages, first run only...
  pushd "%~dp0preCheckTalk"
  call npm ci --omit=dev
  if errorlevel 1 (
    popd
    echo [ERROR] Package install failed. Check the internet connection and run again.
    pause
    exit /b 1
  )
  popd
)
start "" http://127.0.0.1:8000/
"%NODE%" server.mjs
pause
