@echo off
chcp 65001 >nul
setlocal
set "ROOT=%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo [wb-purge] Node.js not found in PATH.
  pause
  exit /b 1
)
node "%ROOT%bin\wb-purge.js" uninstall --yes %*
echo.
echo Done. Restart WorkBuddy or open a NEW chat.
pause
