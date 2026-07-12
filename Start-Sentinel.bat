@echo off
chcp 65001 >nul
title Sentinel
cd /d "%~dp0"

where dotnet >nul 2>nul
if errorlevel 1 (
  echo.
  echo   [!] .NET is not installed.  /  .NET 이 설치되어 있지 않습니다.
  echo       Install .NET SDK 10.0, then double-click this file again.
  echo       .NET SDK 10.0 을(를) 설치한 뒤 이 파일을 다시 더블클릭하세요.
  echo       https://dotnet.microsoft.com/download/dotnet/10.0
  echo.
  pause
  exit /b 1
)

echo.
echo   ==============================================
echo      Starting Sentinel  /  Sentinel 을 시작합니다
echo   ==============================================
echo.
echo   - Your browser opens automatically when ready.
echo     준비가 되면 브라우저가 자동으로 열립니다.
echo     (First run may take 1-2 min. / 처음 실행은 1~2분 걸릴 수 있어요.)
echo   - Closing this window stops Sentinel. Press Ctrl+C to stop.
echo     이 창을 닫으면 Sentinel 도 꺼집니다. 끄려면 Ctrl+C 를 누르세요.
echo.

REM Open the browser once the host answers /health (background watcher).
REM 호스트가 준비되면(/health 응답) 브라우저를 자동으로 여는 백그라운드 감시.
start "" /min powershell -NoProfile -WindowStyle Hidden -Command "for($i=0;$i -lt 90;$i++){try{$null=Invoke-WebRequest -UseBasicParsing http://localhost:5034/health -TimeoutSec 2; Start-Process 'http://localhost:5034'; break}catch{Start-Sleep 2}}"

dotnet run --project src/Sentinel.Host

echo.
echo   Sentinel stopped. Press any key to close.  /  종료되었습니다. 아무 키나 누르면 닫힙니다.
pause >nul
