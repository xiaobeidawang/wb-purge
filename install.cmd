@echo off
chcp 65001 >nul
setlocal
set "ROOT=%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo [wb-purge] Node.js not found in PATH. Install Node ^>= 22.5 first.
  pause
  exit /b 1
)
node "%ROOT%bin\wb-purge.js" apply %*
echo.
echo Done. Restart WorkBuddy or open a NEW chat, then use /wb-purge or ask: wb-purge status
pause
