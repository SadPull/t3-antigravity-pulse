@echo off
REM One-click helper to restart T3 Code (Beta) with local loopback debug port for T3 Antigravity Pulse
set "T3_EXE=%LOCALAPPDATA%\Programs\t3code\T3 Code (Beta).exe"
if not exist "%T3_EXE%" set "T3_EXE=%LOCALAPPDATA%\Programs\t3code\T3 Code.exe"
taskkill /IM "T3 Code (Beta).exe" /T >nul 2>&1
taskkill /IM "T3 Code.exe" /T >nul 2>&1
timeout /t 2 /nobreak >nul
taskkill /F /IM "T3 Code (Beta).exe" /T >nul 2>&1
taskkill /F /IM "T3 Code.exe" /T >nul 2>&1
start "" "%T3_EXE%" --remote-debugging-port=0 --remote-debugging-address=127.0.0.1
