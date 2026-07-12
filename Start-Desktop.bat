@echo off
chcp 65001 >nul
title Sentinel Desktop
cd /d "%~dp0"

where dotnet >nul 2>nul
if errorlevel 1 (
  echo.
  echo   [!] .NET is not installed.  /  .NET 이 설치되어 있지 않습니다.
  echo       Install .NET SDK 10.0, then run again.  /  .NET SDK 10.0 설치 후 다시 실행하세요.
  echo       https://dotnet.microsoft.com/download/dotnet/10.0
  echo.
  pause
  exit /b 1
)

echo.
echo   Starting the Sentinel desktop app...  /  Sentinel 데스크톱 앱을 실행합니다...
echo   Start the host first with 'Start-Sentinel.bat' to see capabilities.
echo   먼저 'Start-Sentinel.bat' 으로 호스트가 켜져 있어야 기능이 보입니다.
echo   (First run may take a moment. / 처음 실행은 준비 작업으로 시간이 걸릴 수 있어요.)
echo.

dotnet run --project src/Sentinel.Desktop

echo.
echo   App closed. Press any key to close this window.  /  앱이 종료되었습니다. 아무 키나 누르면 닫힙니다.
pause >nul
