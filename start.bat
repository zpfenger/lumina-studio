@echo off
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   [ERROR] Node.js not found.
  echo   Please install Node.js 22.18 or newer from https://nodejs.org
  echo.
  pause
  exit /b 1
)

chcp 65001 >nul
title Lumina Studio

if not exist "node_modules" (
  echo   Installing dependencies...
  call npm install --no-audit --no-fund
)

rem 每次启动都重新构建：dist 不在版本库里，只拉代码不构建会继续跑旧前端
echo   Building frontend...
call npm run build
if errorlevel 1 (
  echo.
  echo   [ERROR] Frontend build failed. Fix the errors above, then run this file again.
  echo.
  pause
  exit /b 1
)

echo.
echo   Starting Lumina Studio ...
echo   Keep this window open while you use the app. Press Ctrl+C to stop.
echo.

set AUTO_OPEN=1
node server/index.ts

echo.
echo   Server stopped. If it failed to start, close the window that already
echo   uses the port and run this file again.
pause
