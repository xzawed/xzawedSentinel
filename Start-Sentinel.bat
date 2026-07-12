@echo off
chcp 65001 >nul
title Sentinel
cd /d "%~dp0"

where dotnet >nul 2>nul
if errorlevel 1 (
  echo.
  echo   [!] .NET 이 설치되어 있지 않습니다.
  echo       https://dotnet.microsoft.com/download/dotnet/10.0 에서
  echo       .NET SDK 10.0 을(를) 설치한 뒤 이 파일을 다시 더블클릭하세요.
  echo.
  pause
  exit /b 1
)

echo.
echo   ==============================================
echo      Sentinel 을 시작합니다
echo   ==============================================
echo.
echo   - 준비가 되면 브라우저가 자동으로 열립니다.
echo     (처음 실행은 준비 작업으로 1~2분 걸릴 수 있어요)
echo   - 이 창을 닫으면 Sentinel 도 꺼집니다. 끄려면 Ctrl+C 를 누르세요.
echo.

REM 호스트가 준비되면(/health 응답) 브라우저를 자동으로 여는 백그라운드 감시
start "" /min powershell -NoProfile -WindowStyle Hidden -Command "for($i=0;$i -lt 90;$i++){try{$null=Invoke-WebRequest -UseBasicParsing http://localhost:5034/health -TimeoutSec 2; Start-Process 'http://localhost:5034'; break}catch{Start-Sleep 2}}"

dotnet run --project src/Sentinel.Host

echo.
echo   Sentinel 이 종료되었습니다. 아무 키나 누르면 창이 닫힙니다.
pause >nul
