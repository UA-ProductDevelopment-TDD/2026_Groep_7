@echo off
rem Bittle Studio starten: de server op http://127.0.0.1:8800 en de pagina in de browser (Chrome of Edge voor Bluetooth).
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
  echo Eerst eenmalig Setup.cmd uitvoeren.
  pause
  exit /b 1
)
start "" http://127.0.0.1:8800
".venv\Scripts\python.exe" app\server.py
pause
